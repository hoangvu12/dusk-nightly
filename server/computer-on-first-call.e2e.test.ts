import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFileAtomic } from "./atomic.ts";
import { freePortBlock } from "./testing/ports.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { engineFreePath } from "./testing/engine-free-path.ts";
import { vpsToolsKey } from "./vps-computer-relay.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
let child: ChildProcess;
let home = "";
let base = "";
let stderr = "";
let vpsStateFile = "";
let dumpFile = "";
let callsFile = "";
let resultsFile = "";
let driverLog = "";
const readVpsState = (): { actions?: Array<{ action: string; ownerId: string }> } => JSON.parse(readFileSync(vpsStateFile, "utf8"));
const vpsState = (state: Record<string, unknown> = {}) => writeFileAtomic(vpsStateFile, JSON.stringify(state));
const api = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json() as any;
  expect(response.ok, `${method} ${path}: ${JSON.stringify(result)}`).toBe(true);
  return result;
};
async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean): Promise<T> {
  const end = Date.now() + 30_000;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() >= end) throw new Error(`Fixture wait expired: ${JSON.stringify(value)}\n${stderr}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}
const idle = (botId: string) => until(() => api("GET", "/api/bots?messages=0"), (state) => !state.bots.find((bot: any) => bot.id === botId)?.busy);
const driverCalls = () => existsSync(driverLog) ? readFileSync(driverLog, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
const toolResults = () => existsSync(resultsFile) ? readFileSync(resultsFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
const messages = async (threadId: string): Promise<Array<{ role: string; kind: string; text?: string; tool?: { name: string; ok?: boolean } }>> =>
  (await api("GET", `/api/threads/${threadId}/messages`)).messages;

async function turn(bot: { id: string; threadId: string }, text: string, calls: unknown[] = []) {
  writeFileSync(callsFile, JSON.stringify(calls));
  rmSync(dumpFile, { force: true });
  rmSync(resultsFile, { force: true });
  await api("POST", `/api/bots/${bot.id}/messages`, { text });
  const sent = await until(() => {
    if (!existsSync(dumpFile)) return null;
    try { return JSON.parse(readFileSync(dumpFile, "utf8")); } catch { return null; }
  }, Boolean);
  await idle(bot.id);
  return sent;
}

async function botOn(name: string, computer: string) {
  const { bot } = await api("POST", "/api/bots", { name, modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } });
  await api("PATCH", `/api/bots/${bot.id}`, { computer, browser: false, acknowledgeLocalAuto: true });
  return bot;
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "dusk-first-call-"));
  const data = join(home, "data"), ui = join(home, "static");
  vpsStateFile = join(home, "vps.json");
  dumpFile = join(home, "dump.json");
  callsFile = join(home, "calls.json");
  resultsFile = join(home, "results.jsonl");
  driverLog = join(home, "driver.log");
  vpsState();
  writeFileAtomic(join(home, "vm.json"), "{}");
  mkdirSync(data);
  mkdirSync(join(ui, "assets"), { recursive: true });
  writeFileSync(join(ui, "index.html"), "<title>Computer on first call</title>");
  writeFileSync(join(ui, "assets", "test.css"), "body{}");
  writeFileSync(join(data, "vps-computer-tools.json"), JSON.stringify({ [vpsToolsKey({ desktop: "cua", driver_version: "fixture" })]: [
    { name: "screenshot", inputSchema: { type: "object", properties: {} } },
  ] }));
  writeFileSync(join(data, "config.json"), JSON.stringify({ features: { llmThreadTitles: false }, vps: { sshAlias: "fixture-vps", mode: "per-bot" }, instances: { claude: {
    driver: "claudeAgent", config: { cli: join(ROOT, "server/testing/fake-claude-cli.ts") },
    environment: { FAKE_CLAUDE_DUMP: dumpFile, FAKE_CLAUDE_TOOL_CALLS_FILE: callsFile, FAKE_CLAUDE_TOOL_RESULTS: resultsFile },
  } } }));
  const port = await freePortBlock([0, 1]);
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["--import", pathToFileURL(join(ROOT, "server/testing/group-local-vm-hooks.mjs")).href, join(ROOT, "server/index.ts")], {
    cwd: ROOT, env: {
      PATH: engineFreePath(home), DUSK_TEST_SEALED_PATH: "1", ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      HOME: home, USERPROFILE: home, DUSK_DATA_DIR: data, APPDATA: join(home, "appdata"), LOCALAPPDATA: join(home, "localappdata"),
      TEMP: home, TMP: home, TMPDIR: home, DUSK_PORT: String(port), DUSK_WEBHOOK_PORT: String(port + 1), DUSK_STATIC_DIR: ui,
      DUSK_TEST_VM_STATE: join(home, "vm.json"), DUSK_TEST_VPS_STATE: vpsStateFile, DUSK_TEST_VPS_DRIVER_LOG: driverLog,
    }, stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout!.on("data", () => {});
  child.stderr!.on("data", (chunk) => { stderr += chunk; });
  await until(async () => {
    if (child.exitCode !== null) throw new Error(stderr);
    try { return (await fetch(base + "/api/health")).ok; } catch { return false; }
  }, Boolean);
  const seeded = (await api("GET", "/api/bots?messages=0")).bots.find((bot: any) => bot.chiefOfStaff);
  if (seeded) await api("PATCH", `/api/bots/${seeded.id}`, { chiefOfStaff: false });
}, 60_000);
afterAll(async () => {
  if (child) await waitForExit(child, { signal: "SIGTERM" });
  if (home) await removeTempDir(home);
});

describe("a turn on a server the desktop app did not start", () => {
  it("does not offer This PC, and a bot already set to it answers as on Auto", async () => {
    expect((await api("GET", "/api/config")).offersThisComputer).toBe(false);
    const bot = await botOn("Gigi fixture", "local");
    await turn(bot, "what is 2 + 2");
    const lines = await messages(bot.threadId);
    expect(lines.some((line) => line.role === "bot" && line.kind === "text")).toBe(true);
    expect(lines.filter((line) => line.tool?.ok === false)).toEqual([]);
    expect(readVpsState().actions ?? []).toEqual([]);
  }, 60_000);

  it("leaves the VPS computer the person chose asleep through a plain message, and its first computer call wakes it", async () => {
    const bot = await botOn("Ember fixture", "cloud");
    vpsState({ containers: { [bot.id]: "stopped" } });
    const plain: any = await turn(bot, "what is 2 + 2");
    expect(plain.mcpConfig.mcpServers.computer.url).toMatch(/\/api\/internal\/mcp-http\/computer$/);
    expect(readVpsState().actions ?? []).toEqual([]);

    await turn(bot, "take a screenshot", [{ name: "screenshot", server: "computer", input: {} }]);
    expect(readVpsState().actions).toEqual([{ action: "start", ownerId: bot.id }]);
    expect(driverCalls().map((entry) => [entry.ownerId, entry.call.name])).toEqual([[bot.id, "screenshot"]]);
  }, 60_000);

  it("puts a failed wake in that computer call's result, and the turn still answers", async () => {
    const bot = await botOn("Cinder fixture", "cloud");
    vpsState({ containers: { [bot.id]: "stopped" }, failStart: "the desktop image could not be pulled: disk full" });
    await turn(bot, "check the release page for me", [{ name: "screenshot", server: "computer", input: {} }]);
    expect(toolResults()).toMatchObject([{ server: "computer", name: "screenshot", ok: false }]);
    expect(JSON.stringify(toolResults()[0].content)).toContain("disk full");
    const lines = await messages(bot.threadId);
    expect(lines.some((line) => line.role === "bot" && line.kind === "text")).toBe(true);
    expect(JSON.stringify(lines)).not.toContain("failed to respond");
    expect(readVpsState().actions ?? []).toEqual([]);
  }, 60_000);

  it("gives a bot set to Off no computer tools", async () => {
    const bot = await botOn("Ash fixture", "off");
    vpsState({ containers: { [bot.id]: "stopped" } });
    const sent: any = await turn(bot, "take a screenshot");
    expect(sent.mcpConfig.mcpServers.computer).toBeUndefined();
    expect(readVpsState().actions ?? []).toEqual([]);
  }, 60_000);
});
