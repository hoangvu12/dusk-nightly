import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { OFFLINE_WITHIN_MS } from "./device-link/link.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "testing", "fake-claude-cli.ts");
const INSTRUCTION = "Sign every reply with the word Quillfeather.";
const REMEMBERED = "The person's sister Odalys lives in Lisbon.";
const SKILL = "When asked for a haiku, count syllables on your fingers first.";
const WRITTEN = "The person keeps the shed key under the blue pot.";
const WHILE_AWAY = "The person moved the bike to the garage.";
const writerNotes = (writer: string) => Array.from({ length: 5 }, (_, index) => `Writer ${writer} recorded garden fact number ${index + 1}.`);

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let scratch: string;
let nova: string;
let helper: string;
const files = () => ({
  tools: join(scratch, "desktop-d-tools.json"), results: join(scratch, "desktop-d-results.jsonl"),
  serverADumps: join(scratch, "server-a-dumps"), serverAResults: join(scratch, "server-a-results.jsonl"), release: join(scratch, "server-a-release"),
});

type Bot = { id: string; threadId: string };
const bots = async (server: LinkedServer): Promise<Bot[]> => ((await (await fetch(`${server.url}/api/bots?messages=0`)).json()) as { bots: Bot[] }).bots;
const messages = async (server: LinkedServer, botId: string, threadId: string): Promise<Array<{ role: string; text?: string }>> =>
  ((await runControlDusk(["messages", "--bot", botId, "--task", threadId, "--limit", "200", "--url", server.url])) as { messages: never[] }).messages;
const memoryText = async (server: LinkedServer, botId: string): Promise<string> =>
  ((await (await fetch(`${server.url}/api/bots/${botId}/memory?notes`)).json()) as { notes: Array<{ text: string }> }).notes.map((note) => note.text).join("\n");
const json = (body: unknown) => ({ headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function desktopDTurn(calls: Array<Record<string, unknown>>, name = "start_thread"): Promise<string[]> {
  const { tools, results } = files();
  writeFileSync(tools, JSON.stringify(calls.map((input) => ({ server: "agents", name, input }))));
  const count = () => existsSync(results) ? readFileSync(results, "utf8").split("\n").filter(Boolean).length : 0;
  const before = count();
  const main = (await bots(desktopD)).find((bot) => bot.id === nova)!.threadId;
  await runControlDusk(["send", "--bot", nova, "--text", "go", "--url", desktopD.url]);
  await expect.poll(count, { timeout: 60_000 }).toBeGreaterThanOrEqual(before + calls.length);
  writeFileSync(tools, "[]");
  await runControlDusk(["wait", "--bot", nova, "--task", main, "--timeout", "60", "--url", desktopD.url]);
  return readFileSync(results, "utf8").split("\n").filter(Boolean).slice(before)
    .map((line) => (JSON.parse(line) as { content: Array<{ text: string }> }).content.map((part) => part.text).join("\n"));
}

const startOnServerA = (title: string, instanceId: string, extra: Record<string, unknown> = {}) =>
  ({ title, message: `Do ${title}.`, device: "server-a", model_selection: { instanceId, model: "claude-opus-5" }, ...extra });

async function dumpOf(title: string): Promise<string> {
  const find = () => readdirSync(files().serverADumps).map((name) => readFileSync(join(files().serverADumps, name), "utf8")).find((dump) => dump.includes(`Do ${title}.`));
  await expect.poll(find, { timeout: 30_000 }).toBeDefined();
  return find()!;
}

async function serverAResult(fragment: string): Promise<string> {
  const find = () => existsSync(files().serverAResults)
    ? readFileSync(files().serverAResults, "utf8").split("\n").filter(Boolean).map((line) => JSON.stringify(JSON.parse(line))).find((line) => line.includes(fragment))
    : undefined;
  await expect.poll(find, { timeout: 60_000 }).toBeDefined();
  return find()!;
}

async function otherOffline(server: LinkedServer): Promise<void> {
  await expect.poll(async () => ((await (await fetch(`${server.url}/api/devices`)).json()) as DevicesView).devices.find((device) => !device.self)?.online,
    { timeout: OFFLINE_WITHIN_MS + 2_000 }).toBe(false);
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "dusk-remote-persona-"));
  const { tools, results, serverADumps, serverAResults, release } = files();
  writeFileSync(tools, "[]");
  writeFileSync(join(scratch, "server-a-tools.json"), "[]");
  mkdirSync(serverADumps);
  linked = await launchLinkedServers(["desktop-d", "server-a"]);
  [desktopD, serverA] = linked.servers as [LinkedServer, LinkedServer];
  const fake = (environment: Record<string, string>) => ({ driver: "claudeAgent", displayName: "Fixture", config: { cli: FAKE_CLI }, environment });
  const remember = (text: string) => ({ server: "agents", name: "memory_update", input: { action: "append", text } });
  const onServerA = (calls: unknown[], extra: Record<string, string> = {}) =>
    fake({ FAKE_CLAUDE_TOOL_CALLS: JSON.stringify(calls), FAKE_CLAUDE_DUMP_DIR: serverADumps, FAKE_CLAUDE_TOOL_RESULTS: serverAResults, ...extra });
  const configs: Array<[LinkedServer, Record<string, unknown>]> = [
    [desktopD, { claude: fake({ FAKE_CLAUDE_TOOL_CALLS_FILE: tools, FAKE_CLAUDE_TOOL_RESULTS: results }) }],
    [serverA, {
      claude: fake({ FAKE_CLAUDE_TOOL_CALLS_FILE: join(scratch, "server-a-tools.json"), FAKE_CLAUDE_DUMP_DIR: serverADumps, FAKE_CLAUDE_TOOL_RESULTS: serverAResults, FAKE_CLAUDE_RELEASE: release }),
      quiet: onServerA([]),
      writer: onServerA([remember(WRITTEN)]),
      writerA: onServerA(writerNotes("A").map(remember)),
      writerB: onServerA(writerNotes("B").map(remember)),
      away: onServerA([{ name: "Bash", input: { command: "true" }, hold: true, output: "ok" }, remember(WHILE_AWAY)], { FAKE_CLAUDE_RELEASE: release }),
    }],
  ];
  for (const [server, instances] of configs) {
    await server.stop();
    writeFileSync(join(server.dataDir, "config.json"), JSON.stringify({ language: "en", instances }));
    await server.start();
  }
  await vi.waitFor(async () => {
    const views = await Promise.all([desktopD, serverA].map(async (server) => (await (await fetch(`${server.url}/api/devices`)).json()) as DevicesView));
    expect(views.every((view) => view.devices.every((device) => device.online))).toBe(true);
  }, { timeout: 20_000, interval: 250 });
  [nova, helper] = await Promise.all([desktopD, serverA].map(async (server) => (await bots(server))[0]!.id));
  expect((await fetch(`${desktopD.url}/api/bots/${nova}`, { method: "PATCH", ...json({ name: "Nova", soul: INSTRUCTION }) })).status).toBe(200);
  expect((await fetch(`${desktopD.url}/api/bots/${nova}/memory`, { method: "PUT", ...json({ text: `# Memory\n\n- 2026-12-16 · ${REMEMBERED}\n` }) })).status).toBe(200);
  const skill = `---\nname: haiku-habit\ndescription: How Nova writes haiku.\n---\n${SKILL}\n`;
  const added = await fetch(`${desktopD.url}/api/bots/${nova}/skill-template`, { method: "POST", ...json({ name: "haiku-habit", description: "How Nova writes haiku.", source: "test", text: skill, enabled: true }) });
  expect(added.status).toBe(201);
}, 240_000);

afterAll(async () => {
  await linked?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}, 60_000);

describe("a bot's thread on another device", () => {
  it("acts as the bot: its instructions, skills and memory reach the thread on the other device", async () => {
    await desktopDTurn([startOnServerA("Plan the week", "quiet")]);
    const dump = await dumpOf("Plan the week");
    expect(dump).toContain(INSTRUCTION);
    expect(dump).toContain(REMEMBERED);
    expect(dump).toContain(SKILL);
    expect(dump).toContain("You are Nova");
  }, 180_000);

  it("saves the thread's memory note in the bot's memory on its own device, and nowhere else", async () => {
    await desktopDTurn([startOnServerA("Find the key", "writer")]);
    await serverAResult(WRITTEN);
    await expect.poll(() => memoryText(desktopD, nova), { timeout: 30_000 }).toContain(WRITTEN);
    expect(await memoryText(serverA, helper)).not.toContain(WRITTEN);
  }, 180_000);

  it("keeps every note of two threads writing memory at once, each thread's in its order", async () => {
    await desktopDTurn([startOnServerA("Garden A", "writerA"), startOnServerA("Garden B", "writerB")]);
    const all = [...writerNotes("A"), ...writerNotes("B")];
    await expect.poll(async () => {
      const text = await memoryText(desktopD, nova);
      return all.filter((note) => text.includes(note)).length;
    }, { timeout: 60_000 }).toBe(all.length);
    const text = await memoryText(desktopD, nova);
    for (const writer of ["A", "B"]) {
      const at = writerNotes(writer).map((note) => text.indexOf(note));
      expect(at).toEqual([...at].sort((a, b) => a - b));
    }
  }, 180_000);

  it("with plain, the thread gets only its task: none of the bot's instructions, skills or memory", async () => {
    await desktopDTurn([startOnServerA("Count files", "quiet", { plain: true })]);
    const dump = await dumpOf("Count files");
    for (const carried of [INSTRUCTION, REMEMBERED, SKILL, "You are Nova"]) expect(dump).not.toContain(carried);
  }, 180_000);

  it("coordinates as each named teammate on the other device", async () => {
    const ids = [];
    for (const name of ["Luna", "Sol"]) {
      const created = await fetch(`${desktopD.url}/api/bots`, { method: "POST", ...json({ name }) });
      ids.push(((await created.json()) as { bot: Bot }).bot.id);
    }
    const [receipt] = await desktopDTurn([{ bot_ids: ids, device: "server-a", message: "Review the garden." }], "coordinate_bots");
    expect(receipt?.match(/Started thread/g)).toHaveLength(2);
    await expect.poll(() => readdirSync(files().serverADumps).map((name) => readFileSync(join(files().serverADumps, name), "utf8"))
      .filter((dump) => dump.includes("Review the garden.")).map((dump) => /You are (Luna|Sol|Nova)/.exec(dump)?.[1]).sort(), { timeout: 15_000 }).toEqual(["Luna", "Sol"]);
  }, 90_000);

  async function startAs(name: string, settings: Record<string, unknown>, calls: unknown[]) {
    const created = await fetch(`${desktopD.url}/api/bots`, { method: "POST", ...json({ name, settings }) });
    const { bot } = await created.json() as { bot: Bot };
    writeFileSync(join(scratch, "server-a-tools.json"), JSON.stringify(calls));
    const started = await fetch(`${desktopD.url}/api/bots/${bot.id}/device-threads`, { method: "POST", ...json({ device: serverA.id, threadId: bot.threadId, message: `Do ${name}.` }) });
    const { threadId } = await started.json() as { threadId: string };
    await dumpOf(name);
    return { bot, threadId };
  }

  const rows = async (id: string) => ((await (await fetch(`${serverA.url}/api/threads/${id}/messages`)).json()) as { messages: Array<{ card?: { tool: string; requestId: string }; tool?: { name: string; ok: boolean } }> }).messages;

  it("asks before running a command for an Ask bot on a full-access helper", async () => {
    const { threadId } = await startAs("Careful", { approvalMode: "ask" }, [{ server: "agents", name: "run_command", input: { device: "desktop-d", command: "echo careful" } }]);
    const card = async () => (await rows(threadId)).find((line) => line.card?.tool === "run_command")?.card;
    await expect.poll(card, { timeout: 15_000 }).toBeDefined();
    await fetch(`${serverA.url}/api/threads/${threadId}/respond`, { method: "POST", ...json({ requestId: (await card())!.requestId, behavior: "deny" }) });
    expect(await serverAResult("did not allow")).toContain("desktop-d");
  }, 90_000);

  it("keeps a denied tool unavailable on the helper", async () => {
    await startAs("Limited", { toolScope: { deny: ["mcp:agents:memory_update"] } }, [{ server: "agents", name: "memory_update", input: { action: "append", text: "Forbidden note" } }]);
    expect(await serverAResult("Forbidden note")).toContain('"ok":false');
  }, 90_000);

  it("shows a refusal for late memory and results when the bot moved", async () => {
    const { bot, threadId } = await startAs("Travelling", {}, [{ name: "Bash", input: { command: "true" }, hold: true }, { server: "agents", name: "memory_update", input: { action: "append", text: "Late garden note" } }]);
    const route = `${desktopD.url}/api/device-moves/${bot.id}`;
    expect((await fetch(route, { method: "POST", ...json({ deviceId: serverA.id }) })).status).toBe(202);
    await expect.poll(async () => ((await (await fetch(route)).json()) as { move: { state: string } }).move.state, { timeout: 60_000 }).toBe("moved");
    writeFileSync(files().release, "");
    expect(await serverAResult("Late garden note")).toContain("Not saved: desktop-d refused it: Travelling lives in server-a now. Put this in your result instead.");
    await expect.poll(async () => (await rows(threadId)).map((line) => line.tool), { timeout: 15_000 }).toContainEqual({ name: expect.stringContaining("Travelling lives in server-a now"), ok: false });
    rmSync(files().release, { force: true });
  }, 120_000);

  it("with the bot's device offline, runs from its copy and reports its memory note as not saved", async () => {
    await desktopDTurn([startOnServerA("Tidy the shed", "away")]);
    expect(await dumpOf("Tidy the shed")).toContain(INSTRUCTION);
    await desktopD.stop();
    await otherOffline(serverA);
    writeFileSync(files().release, "");
    expect(await serverAResult(WHILE_AWAY)).toContain("Not saved: desktop-d, where your memory lives, is offline. Put this in your result instead.");
    await desktopD.start();
    const main = (await bots(desktopD)).find((bot) => bot.id === nova)!.threadId;
    await expect.poll(async () => (await messages(desktopD, nova, main)).some((message) => message.role === "user" && message.text?.includes("#Tidy the shed on server-a finished")), { timeout: 60_000 }).toBe(true);
    expect(await memoryText(desktopD, nova)).not.toContain(WHILE_AWAY);
  }, 240_000);
});
