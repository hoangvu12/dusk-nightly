import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runControlDusk } from "../scripts/control-dusk.ts";
import type { WireComputer } from "../shared/computers.ts";
import { launchRestartableServer, type RestartableServer } from "./testing/restartable-server.ts";
import { startFakeE2b } from "./testing/fake-e2b.ts";

const E2B_KEY = `e2b_${randomBytes(20).toString("hex")}`;
const BOX_KEY = `-----BEGIN OPENSSH PRIVATE KEY-----\n${randomBytes(48).toString("base64")}\n-----END OPENSSH PRIVATE KEY-----`;

type Bot = { id: string; threadId: string; computer?: string };

let fake: Awaited<ReturnType<typeof startFakeE2b>>;
let server: RestartableServer;
let scratch: string;
let toolsFile: string;
let boxComputer: WireComputer;
let e2bComputer: WireComputer;
const ENV_KEYS = ["DUSK_E2B_API_URL", "DUSK_VERIFY_HOME_OUTSIDE", "FAKE_CLAUDE_MCP_TOOLS_FILE", "FAKE_CLAUDE_REPLIES"] as const;
const envBefore = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${server.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(60_000),
  });
  return { status: response.status, body: await response.json() as T };
}

async function autoBot(name: string): Promise<Bot> {
  const bot = (await api<{ bot: Bot }>("/api/bots", { method: "POST", body: { name } })).body.bot;
  const patched = await api<{ bot: Bot }>(`/api/bots/${bot.id}`, { method: "PATCH", body: { computer: null, browser: false } });
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  expect(patched.body.bot.computer).toBeUndefined();
  return bot;
}

const sandboxesOf = (botId: string) => [...fake.sandboxes.values()]
  .filter((sandbox) => (sandbox.create.metadata as Record<string, string>).duskBot === createHash("sha256").update(botId).digest("hex").slice(0, 16));
type Activity = { kind?: string; tool?: { name: string; output?: string } };
const activities = async (threadId: string) => ((await api<{ messages: Activity[] }>(`/api/threads/${threadId}/messages`)).body.messages).filter((line) => line.kind === "activity");
const notes = async (threadId: string) => (await activities(threadId)).map((line) => line.tool?.name);
const resultJson = (text: string | undefined) => JSON.parse((text ?? "").replace(/\n[\s\S]*$/, "")) as Record<string, unknown>;

async function selectComputerAnswer(bot: Bot, threadId: string, text: string, tools: unknown[]): Promise<string | undefined> {
  writeFileSync(toolsFile, JSON.stringify(tools));
  const before = (await activities(threadId)).length;
  await runControlDusk(["send", "--bot", bot.id, "--task", threadId, "--text", text, "--url", server.url]);
  await runControlDusk(["wait", "--bot", bot.id, "--task", threadId, "--timeout", "60", "--for", "job", "--url", server.url]);
  const call = (await activities(threadId)).slice(before).find((line) => line.tool?.name === "mcp__agents__select_computer");
  if (call?.tool?.output === undefined) return undefined;
  return (JSON.parse(call.tool.output) as Array<{ text: unknown }>).map((part) => typeof part.text === "string" ? part.text : JSON.stringify(part.text)).join("");
}

const sshDir = () => dirname(execFileSync(process.platform === "win32" ? "where" : "which", ["ssh-keygen"], { encoding: "utf8" }).split(/\r?\n/)[0]!);

describe("Auto picks the owner's SSH box first and E2B when it can't, and select_computer picks by name", () => {
  beforeAll(async () => {
    fake = await startFakeE2b({ apiKey: E2B_KEY });
    scratch = mkdtempSync(join(tmpdir(), "dusk-computer-choice-"));
    toolsFile = join(scratch, "tools.json");
    writeFileSync(toolsFile, "[]");
    Object.assign(process.env, {
      DUSK_E2B_API_URL: fake.endpoints.apiUrl, DUSK_VERIFY_HOME_OUTSIDE: "1",
      FAKE_CLAUDE_MCP_TOOLS_FILE: toolsFile, FAKE_CLAUDE_REPLIES: JSON.stringify(["Done."]),
    });
    server = await launchRestartableServer({ pathFirst: sshDir() });
    const box = await api<{ computer: WireComputer }>("/api/computers", { method: "POST", body: { name: "Studio box", address: "dusk@127.0.0.1:1", secret: BOX_KEY } });
    expect(box.status, JSON.stringify(box.body)).toBe(201);
    boxComputer = box.body.computer;
    const e2b = await api<{ computer: WireComputer }>("/api/computers", { method: "POST", body: { kind: "e2b", name: "E2B", address: "", secret: E2B_KEY } });
    expect(e2b.status, JSON.stringify(e2b.body)).toBe(201);
    e2bComputer = e2b.body.computer;
  }, 90_000);

  afterAll(async () => {
    await server?.close();
    await fake?.close();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    for (const key of ENV_KEYS) { if (envBefore[key] === undefined) delete process.env[key]; else process.env[key] = envBefore[key]; }
  }, 60_000);

  it("gives an Auto bot an E2B sandbox when the SSH box can't be reached, and says so in its chat", async () => {
    const bot = await autoBot("Fallback");
    const listed = resultJson(await selectComputerAnswer(bot, bot.threadId, "Hello", [{ server: "agents", tool: "select_computer", arguments: {} }]));
    expect(listed.options).toEqual([expect.objectContaining({ surface: "cloud", available: true, ready: false })]);
    expect(sandboxesOf(bot.id), "a turn that needs no screen creates no sandbox").toHaveLength(0);

    const before = fake.sshdConnections();
    const picked = resultJson(await selectComputerAnswer(bot, bot.threadId, "Open the booking site on your own screen", [
      { server: "agents", tool: "select_computer", arguments: { surface: "cloud" } },
      { server: "computer", tool: "get_screen_size", arguments: {} },
    ]));
    expect(picked).toMatchObject({ status: "ready", surface: "cloud" });
    await expect.poll(() => sandboxesOf(bot.id).length, { timeout: 60_000 }).toBe(1);
    await expect.poll(() => notes(bot.threadId), { timeout: 30_000 }).toContain("Studio box can't be reached, so this bot's desktop runs on E2B instead.");
    await expect.poll(() => fake.sshdConnections(), { timeout: 30_000, message: "the Desktop's Docker commands went to the sandbox" }).toBeGreaterThan(before);

    await api(`/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} });
    expect(sandboxesOf(bot.id), "its next screen action stays on the same sandbox").toHaveLength(1);
    expect((await notes(bot.threadId)).filter((line) => line?.includes("can't be reached, so")), "the note is said once").toHaveLength(1);
  }, 180_000);

  it("lists the owner's computers by name, and a named choice holds for that thread only", async () => {
    const bot = await autoBot("Chooser");
    const listed = await selectComputerAnswer(bot, bot.threadId, "Which computers can you use?", [{ server: "agents", tool: "select_computer", arguments: {} }]);
    expect(resultJson(listed)).toMatchObject({ computers: [{ name: "Studio box", kind: "ssh" }, { name: "E2B", kind: "e2b" }], chosenComputer: null });

    const unknown = await selectComputerAnswer(bot, bot.threadId, "Use the attic box", [{ server: "agents", tool: "select_computer", arguments: { computer: "Attic" } }]);
    expect(unknown).toContain("No computer has that name. The owner's computers: Studio box, E2B.");

    const onBox = await selectComputerAnswer(bot, bot.threadId, "Use the studio box for this", [{ server: "agents", tool: "select_computer", arguments: { computer: "Studio box" } }]);
    expect(resultJson(onBox)).toMatchObject({ status: "pending", computer: "Studio box" });
    await expect.poll(async () => (await notes(bot.threadId)).some((line) => line?.includes("Docker on Studio box can't be reached")), { timeout: 60_000 }).toBe(true);
    expect(sandboxesOf(bot.id), "the next screen action went to the chosen box, not to E2B").toHaveLength(0);

    const chosen = await selectComputerAnswer(bot, bot.threadId, "Use E2B for this", [{ server: "agents", tool: "select_computer", arguments: { computer: "e2b" } }]);
    expect(resultJson(chosen)).toMatchObject({ status: "pending", computer: "E2B" });
    await expect.poll(() => sandboxesOf(bot.id).length, { timeout: 60_000, message: "the next screen action uses E2B" }).toBe(1);
    expect((await notes(bot.threadId)).some((line) => line?.includes("runs on E2B instead")), "a chosen computer is no fallback").toBe(false);
    const again = await selectComputerAnswer(bot, bot.threadId, "Which computer now?", [{ server: "agents", tool: "select_computer", arguments: {} }]);
    expect(resultJson(again)).toMatchObject({ chosenComputer: "E2B" });

    const other = (await api<{ task?: { threadId: string }; threadId?: string }>(`/api/bots/${bot.id}/tasks`, { method: "POST", body: { title: "Other chat" } })).body;
    const otherThread = other.task?.threadId ?? other.threadId!;
    const elsewhere = await selectComputerAnswer(bot, otherThread, "Which computer here?", [{ server: "agents", tool: "select_computer", arguments: {} }]);
    expect(resultJson(elsewhere)).toMatchObject({ chosenComputer: null });
  }, 240_000);

  it("pauses a bot's sandbox when it is set to another computer, resumes the same one when set back, and deletes it with the bot", async () => {
    const setTo = (bot: Bot, computer: WireComputer) => api(`/api/bots/${bot.id}`, { method: "PATCH", body: { computer: "cloud", vpsAlias: computer.alias, browser: false } });
    const onE2b = async (name: string) => {
      const bot = (await api<{ bot: Bot }>("/api/bots", { method: "POST", body: { name } })).body.bot;
      expect((await setTo(bot, e2bComputer)).status).toBe(200);
      await api(`/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} });
      expect(sandboxesOf(bot.id)).toHaveLength(1);
      return bot;
    };
    const moving = await onE2b("Moves to the box and back");
    const staying = await onE2b("Stays");
    const [sandbox] = sandboxesOf(moving.id);
    expect((await setTo(moving, boxComputer)).status).toBe(200);
    await expect.poll(() => sandbox!.state, { timeout: 20_000 }).toBe("paused");
    expect(sandboxesOf(moving.id)).toEqual([sandbox]);

    expect((await setTo(moving, e2bComputer)).status).toBe(200);
    await api(`/api/bots/${moving.id}/computer/provision`, { method: "POST", body: {} });
    expect(sandboxesOf(moving.id), "set back to E2B, it resumes the sandbox it had").toEqual([sandbox]);
    expect(sandbox!.state).toBe("running");

    expect((await api(`/api/bots/${moving.id}`, { method: "DELETE" })).status).toBe(200);
    await expect.poll(() => sandboxesOf(moving.id).length, { timeout: 20_000 }).toBe(0);
    expect(sandboxesOf(staying.id).map((one) => one.state), "a bot still set to E2B keeps its sandbox running").toEqual(["running"]);
  }, 180_000);
});
