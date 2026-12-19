import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { OFFLINE_WITHIN_MS } from "./device-link/link.ts";
import { startFakeHttpMcp } from "./testing/fake-http-mcp-server.ts";
import { agentsEnv, type McpMount } from "./testing/mounted-mcp.ts";
import { launchLinkedServers, recentlyOfflineError, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "testing", "fake-claude-cli.ts");
const FAKE_MCP = join(dirname(fileURLToPath(import.meta.url)), "testing", "fake-mcp-server.ts");
const ALMANAC_KEY = "almanac-key-for-the-test";
const INSTRUCTION = "Sign every reply with the word Quillfeather.";
const REMEMBERED = "The person's sister Odalys lives in Lisbon.";
const SKILL = "When asked for a haiku, count syllables on your fingers first.";
const WRITTEN = "The person keeps the shed key under the blue pot.";
const WHILE_AWAY = "The person moved the bike to the garage.";
const CHANGED = "Sign every reply with the word Marigold.";
const RUN_CALLS = "Run the scripted calls.";
const writerNotes = (writer: string) => Array.from({ length: 5 }, (_, index) => `Writer ${writer} recorded garden fact number ${index + 1}.`);

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let scratch: string;
let nova: string;
let serverADusk: string;
const files = () => ({
  tools: join(scratch, "desktop-d-tools.json"), results: join(scratch, "desktop-d-results.jsonl"),
  serverADumps: join(scratch, "server-a-dumps"), serverAResults: join(scratch, "server-a-results.jsonl"), release: join(scratch, "server-a-release"),
});

type Bot = { id: string; threadId: string; modelSelection: { instanceId: string; model: string }; tasks: Array<{ threadId: string; busy?: boolean }> };
const bots = async (server: LinkedServer): Promise<Bot[]> => ((await (await fetch(`${server.url}/api/bots?messages=0`)).json()) as { bots: Bot[] }).bots;
const messages = async (server: LinkedServer, botId: string, threadId: string): Promise<Array<{ role: string; text?: string }>> =>
  ((await runControlDusk(["messages", "--bot", botId, "--task", threadId, "--limit", "200", "--url", server.url])) as { messages: never[] }).messages;
const memoryText = async (server: LinkedServer, botId: string): Promise<string> => {
  const { facts, review } = (await (await fetch(`${server.url}/api/bots/${botId}/library`)).json()) as { facts: Array<{ text: string }>; review: Array<{ text: string }> };
  return [...facts, ...review].map((fact) => fact.text).join("\n");
};
const json = (body: unknown) => ({ headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const startedByNova: string[] = [];

async function desktopDTurn(calls: Array<Record<string, unknown>>, name = "start_thread"): Promise<string[]> {
  const { tools, results } = files();
  const count = () => existsSync(results) ? readFileSync(results, "utf8").split("\n").filter(Boolean).length : 0;
  const before = count();
  const main = (await bots(desktopD)).find((bot) => bot.id === nova)!.threadId;
  await expect.poll(async () => {
    const said = (await messages(desktopD, nova, main)).filter((message) => message.role === "user").map((message) => message.text ?? "");
    return startedByNova.every((threadId) => said.some((text) => text.includes(`[thread id: ${threadId}]`)));
  }, { timeout: 60_000 }).toBe(true);
  await runControlDusk(["wait", "--bot", nova, "--task", main, "--timeout", "60", "--url", desktopD.url]);
  writeFileSync(tools, JSON.stringify(calls.map((input) => ({ server: "agents", name, input }))));
  await runControlDusk(["send", "--bot", nova, "--text", RUN_CALLS, "--url", desktopD.url]);
  await expect.poll(count, { timeout: 60_000 }).toBeGreaterThanOrEqual(before + calls.length);
  await runControlDusk(["wait", "--bot", nova, "--task", main, "--timeout", "60", "--url", desktopD.url]);
  const receipts = readFileSync(results, "utf8").split("\n").filter(Boolean).slice(before)
    .map((line) => (JSON.parse(line) as { content: Array<{ text: string }> }).content.map((part) => part.text).join("\n"));
  startedByNova.push(...receipts.flatMap((receipt) => [...receipt.matchAll(/thread id: ([\w-]+)/g)].map((found) => found[1]!)));
  return receipts;
}

const startOnServerA = (title: string, instanceId: string, extra: Record<string, unknown> = {}) =>
  ({ title, message: `Do ${title}.`, device: "server-a", model_selection: { instanceId, model: "claude-opus-5" }, ...extra });

const ownRecords = async (server: LinkedServer): Promise<Bot[]> => ((await (await fetch(`${server.url}/api/bots?messages=0`, { headers: { "x-dusk-own-only": "1" } })).json()) as { bots: Bot[] }).bots;
const threadIdOf = (receipt: string | undefined) => /thread id: ([\w-]+)/.exec(receipt!)![1]!;
const dumpOf = (title: string) => dumpWith(`Do ${title}.`);

async function dumpWith(text: string): Promise<string> {
  const find = () => readdirSync(files().serverADumps).map((name) => readFileSync(join(files().serverADumps, name), "utf8")).find((dump) => dump.includes(text));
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

async function followUp(threadId: string, text: string, botId = nova): Promise<Response> {
  await expect.poll(async () => ((await (await fetch(`${serverA.url}/api/threads/${threadId}/job?scope=turn`)).json()) as { state: string }).state, { timeout: 60_000 })
    .toMatch(/^(needs-input|completed|failed|stalled|idle)$/);
  return fetch(`${serverA.url}/api/bots/${botId}/messages`, { method: "POST", ...json({ threadId, text }) });
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

function textIfStillThere(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

async function otherOffline(server: LinkedServer): Promise<void> {
  await expect.poll(async () => ((await (await fetch(`${server.url}/api/devices`)).json()) as DevicesView).devices.find((device) => !device.self)?.online,
    { timeout: OFFLINE_WITHIN_MS + 2_000 }).toBe(false);
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "dusk-remote-persona-"));
  const { tools, results, serverADumps, serverAResults, release } = files();
  writeFileSync(join(scratch, "server-a-tools.json"), "[]");
  mkdirSync(serverADumps);
  linked = await launchLinkedServers(["desktop-d", "server-a"]);
  [desktopD, serverA] = linked.servers as [LinkedServer, LinkedServer];
  const fake = (environment: Record<string, string>) => ({ driver: "claudeAgent", displayName: "Fixture", config: { cli: FAKE_CLI }, environment });
  const remember = (text: string, name: string) => ({ server: "agents", name: "memory_update", input: { action: "write", type: "workstream", fact: text, meta: { name } } });
  const onServerA = (calls: unknown[], extra: Record<string, string> = {}) =>
    fake({ FAKE_CLAUDE_TOOL_CALLS: JSON.stringify(calls), FAKE_CLAUDE_DUMP_DIR: serverADumps, FAKE_CLAUDE_TOOL_RESULTS: serverAResults, ...extra });
  const configs: Array<[LinkedServer, Record<string, unknown>]> = [
    [desktopD, { claude: fake({ FAKE_CLAUDE_TOOL_CALLS_FILE: tools, FAKE_CLAUDE_TOOL_CALLS_FOR: RUN_CALLS, FAKE_CLAUDE_TOOL_RESULTS: results }), chosen: fake({}) }],
    [serverA, {
      claude: fake({ FAKE_CLAUDE_TOOL_CALLS_FILE: join(scratch, "server-a-tools.json"), FAKE_CLAUDE_DUMP_DIR: serverADumps, FAKE_CLAUDE_TOOL_RESULTS: serverAResults, FAKE_CLAUDE_RELEASE: release }),
      quiet: onServerA([]),
      chosen: onServerA([], { DUSK_TEST_ENGINE: "chosen" }),
      writer: onServerA([remember(WRITTEN, "shed key")]),
      writerA: onServerA(writerNotes("A").map((note) => remember(note, "Writer A"))),
      writerB: onServerA(writerNotes("B").map((note) => remember(note, "Writer B"))),
      away: onServerA([{ name: "Bash", input: { command: "true" }, hold: true, output: "ok" }, remember(WHILE_AWAY, "bike")], { FAKE_CLAUDE_RELEASE: release }),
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
  [nova, serverADusk] = await Promise.all([desktopD, serverA].map(async (server) => (await bots(server))[0]!.id));
  expect((await fetch(`${desktopD.url}/api/bots/${nova}`, { method: "PATCH", ...json({ name: "Nova", soul: INSTRUCTION }) })).status).toBe(200);
  expect((await fetch(`${desktopD.url}/api/bots/${nova}/library/facts`, { method: "POST", ...json({ type: "world", fact: REMEMBERED, meta: { kind: "person", name: "Odalys" } }) })).status).toBe(200);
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

  it("reads the bot's soul from its own device at each turn", async () => {
    const threadId = threadIdOf((await desktopDTurn([startOnServerA("Plan the month", "quiet")]))[0]);
    expect(await dumpOf("Plan the month")).toContain(INSTRUCTION);
    expect((await fetch(`${desktopD.url}/api/bots/${nova}`, { method: "PATCH", ...json({ soul: CHANGED }) })).status).toBe(200);
    try {
      expect((await followUp(threadId, "Now the second week.")).status).toBe(202);
      const next = await dumpWith("Now the second week.");
      expect(next).toContain(CHANGED);
      expect(next).not.toContain(INSTRUCTION);
    } finally {
      expect((await fetch(`${desktopD.url}/api/bots/${nova}`, { method: "PATCH", ...json({ soul: INSTRUCTION }) })).status).toBe(200);
    }
    const main = (await bots(desktopD)).find((bot) => bot.id === nova)!.threadId;
    await expect.poll(async () => (await messages(desktopD, nova, main)).filter((message) => message.role === "user" && message.text?.includes("#Plan the month on server-a finished")).length, { timeout: 60_000 }).toBe(2);
    await runControlDusk(["wait", "--bot", nova, "--task", main, "--timeout", "60", "--url", desktopD.url]);
  }, 180_000);

  it("runs on the engine and model the bot has on its own device, not the other device's default", async () => {
    const { bot: pilot } = await (await fetch(`${desktopD.url}/api/bots`, { method: "POST", ...json({ name: "Pilot" }) })).json() as { bot: Bot };
    expect((await fetch(`${desktopD.url}/api/bots/${pilot.id}`, { method: "PATCH", ...json({ modelSelection: { instanceId: "chosen", model: "claude-haiku-5-5" } }) })).status).toBe(200);
    const started = await fetch(`${desktopD.url}/api/bots/${pilot.id}/device-threads`, { method: "POST", ...json({ device: serverA.id, threadId: pilot.threadId, message: "Do Fly the route." }) });
    expect(started.status).toBe(201);
    const dump = JSON.parse(await dumpOf("Fly the route")) as { argv: string[]; env: Record<string, string> };
    expect(dump.env.DUSK_TEST_ENGINE).toBe("chosen");
    expect(dump.argv[dump.argv.indexOf("--model") + 1]).toBe("claude-haiku-5-5");
    expect((await ownRecords(serverA)).map((bot) => bot.modelSelection)).not.toContainEqual({ instanceId: "chosen", model: "claude-haiku-5-5" });
  }, 180_000);

  it("saves the thread's memory note in the bot's memory on its own device, and nowhere else", async () => {
    await desktopDTurn([startOnServerA("Find the key", "writer")]);
    await serverAResult(WRITTEN);
    await expect.poll(() => memoryText(desktopD, nova), { timeout: 30_000 }).toContain(WRITTEN);
    expect(await memoryText(serverA, serverADusk)).not.toContain(WRITTEN);
  }, 180_000);

  it("keeps every note of two threads writing memory at once", async () => {
    await desktopDTurn([startOnServerA("Garden A", "writerA"), startOnServerA("Garden B", "writerB")]);
    const all = [...writerNotes("A"), ...writerNotes("B")];
    await expect.poll(async () => {
      const text = await memoryText(desktopD, nova);
      return all.filter((note) => text.includes(note)).length;
    }, { timeout: 60_000 }).toBe(all.length);
  }, 180_000);

  it("with plain, the thread gets only its task: none of the bot's instructions, skills or memory", async () => {
    await desktopDTurn([startOnServerA("Count files", "quiet", { plain: true })]);
    const dump = await dumpOf("Count files");
    for (const carried of [INSTRUCTION, REMEMBERED, SKILL, "You are Nova"]) expect(dump).not.toContain(carried);
  }, 180_000);

  it("leaves no copy of the bot's instructions, memory or skills in the other device's data folder", async () => {
    const copies = filesUnder(serverA.dataDir).filter((file) => {
      const text = textIfStillThere(file);
      return [INSTRUCTION, CHANGED, REMEMBERED, SKILL].some((carried) => text.includes(carried));
    });
    expect(copies).toEqual([]);
  }, 60_000);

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

  async function startAs(name: string, settings: Record<string, unknown>, calls: unknown[], patch?: Record<string, unknown>) {
    const created = await fetch(`${desktopD.url}/api/bots`, { method: "POST", ...json({ name, settings }) });
    const { bot } = await created.json() as { bot: Bot };
    if (patch) expect((await fetch(`${desktopD.url}/api/bots/${bot.id}`, { method: "PATCH", ...json(patch) })).status).toBe(200);
    writeFileSync(join(scratch, "server-a-tools.json"), JSON.stringify(calls));
    const started = await fetch(`${desktopD.url}/api/bots/${bot.id}/device-threads`, { method: "POST", ...json({ device: serverA.id, threadId: bot.threadId, message: `Do ${name}.` }) });
    const { threadId } = await started.json() as { threadId: string };
    await dumpOf(name);
    return { bot, threadId };
  }

  const rows = async (id: string) => ((await (await fetch(`${serverA.url}/api/threads/${id}/messages`)).json()) as { messages: Array<{ card?: { tool: string; requestId: string }; tool?: { name: string; ok: boolean } }> }).messages;

  it("asks before running a command for an Ask bot, whatever the other device's own bots allow", async () => {
    const { threadId } = await startAs("Careful", { approvalMode: "ask" }, [{ server: "agents", name: "run_command", input: { device: "desktop-d", command: "echo careful" } }]);
    const card = async () => (await rows(threadId)).find((line) => line.card?.tool === "run_command")?.card;
    await expect.poll(card, { timeout: 15_000 }).toBeDefined();
    await fetch(`${serverA.url}/api/threads/${threadId}/respond`, { method: "POST", ...json({ requestId: (await card())!.requestId, behavior: "deny" }) });
    expect(await serverAResult("did not allow")).toContain("desktop-d");
  }, 90_000);

  it("runs an Ask bot's thread at Ask on the other device, even when the thread that started it was raised", async () => {
    const { bot } = await (await fetch(`${desktopD.url}/api/bots`, { method: "POST", ...json({ name: "Steady", settings: { approvalMode: "ask" } }) })).json() as { bot: Bot };
    const raise = async () => ((await (await fetch(`${desktopD.url}/api/bots/${bot.id}/tasks/${bot.threadId}`, { method: "PATCH", ...json({ approvalMode: "auto", acknowledgeLocalAuto: true }) })).json()) as { task?: { approvalMode: string } }).task?.approvalMode;
    await expect.poll(raise, { timeout: 60_000 }).toBe("auto");
    const started = await fetch(`${desktopD.url}/api/bots/${bot.id}/device-threads`, { method: "POST", ...json({ device: serverA.id, threadId: bot.threadId, message: "Do Steady." }) });
    const { threadId } = await started.json() as { threadId: string };
    await expect.poll(async () => (await bots(serverA)).flatMap((one) => one.tasks as Array<{ threadId: string; approvalMode?: string }>).find((task) => task.threadId === threadId)?.approvalMode, { timeout: 30_000 }).toBe("ask");
  }, 120_000);

  it("gives a bot whose computer is Off no computer tools on the other device", async () => {
    const offered = async (name: string) =>
      agentsEnv((JSON.parse(await dumpOf(name)) as { mcpConfig: { mcpServers: Record<string, McpMount> } }).mcpConfig.mcpServers.agents).DUSK_COMPUTER_SELECTION;
    await startAs("Roamer", {}, []);
    expect(await offered("Roamer")).toBe("1");
    await startAs("Grounded", {}, [], { computer: "off" });
    expect(await offered("Grounded")).toBe("0");
  }, 120_000);

  it("keeps a tool the bot is denied unavailable on the other device", async () => {
    await startAs("Limited", { toolScope: { deny: ["mcp:agents:memory_update"] } }, [{ server: "agents", name: "memory_update", input: { action: "write", type: "workstream", fact: "Forbidden note", meta: { name: "Forbidden note" } } }]);
    expect(await serverAResult("Forbidden note")).toContain('"ok":false');
  }, 90_000);

  it("gets the bot's own link MCP servers from its device, not the other device's, and no command or other bot's server", async () => {
    const almanac = await startFakeHttpMcp({ tools: [{ name: "read_notes", inputSchema: { type: "object", properties: {} } }], requireHeader: { name: "x-almanac-key", value: ALMANAC_KEY } });
    const serverAOwn = await startFakeHttpMcp();
    try {
      const { bot: vega } = await (await fetch(`${desktopD.url}/api/bots`, { method: "POST", ...json({ name: "Vega" }) })).json() as { bot: Bot };
      const add = async (server: LinkedServer, body: Record<string, unknown>) => {
        expect((await fetch(`${server.url}/api/mcp/servers`, { method: "POST", ...json(body) })).status).toBe(201);
        expect((await fetch(`${server.url}/api/mcp/servers/${body.name}`, { method: "PATCH", ...json({ enabled: true }) })).status).toBe(200);
      };
      await add(desktopD, { name: "almanac", type: "http", url: almanac.url, headers: { "X-Almanac-Key": ALMANAC_KEY } });
      await add(desktopD, { name: "desknotes", command: process.execPath, args: ["--experimental-strip-types", "--no-warnings", FAKE_MCP] });
      await add(desktopD, { name: "vegas", type: "http", url: almanac.url, headers: { "X-Almanac-Key": ALMANAC_KEY }, bot: vega.id });
      await add(serverA, { name: "serverown", type: "http", url: serverAOwn.url });
      const serverAList = async () => ((await (await fetch(`${serverA.url}/api/mcp/servers`)).json()) as { servers: Array<{ name: string; url?: string; command?: string }> }).servers
        .map(({ name, url, command }) => ({ name, url, command }));
      const before = await serverAList();

      await startAs("Reader", {}, [{ server: "almanac", name: "read_notes", input: {} }]);
      const { mcpConfig } = JSON.parse(await dumpOf("Reader")) as { mcpConfig: { mcpServers: Record<string, unknown> } };
      expect(Object.keys(mcpConfig.mcpServers)).toContain("almanac");
      for (const absent of ["desknotes", "vegas", "serverown"]) expect(Object.keys(mcpConfig.mcpServers)).not.toContain(absent);
      expect(await serverAResult('"server":"almanac"')).toContain("remote execution recorded");
      expect(almanac.calls).toHaveLength(1);
      expect(await serverAList()).toEqual(before);
    } finally {
      await Promise.all([almanac.close(), serverAOwn.close()]);
    }
  }, 120_000);

  it("shows a refusal for late memory and results when the bot moved", async () => {
    const { bot, threadId } = await startAs("Travelling", {}, [{ name: "Bash", input: { command: "true" }, hold: true }, { server: "agents", name: "memory_update", input: { action: "write", type: "workstream", fact: "Late garden note", meta: { name: "garden" } } }]);
    const route = `${desktopD.url}/api/device-moves/${bot.id}`;
    expect((await fetch(route, { method: "POST", ...json({ deviceId: serverA.id }) })).status).toBe(202);
    await expect.poll(async () => ((await (await fetch(route)).json()) as { move: { state: string } }).move.state, { timeout: 60_000 }).toBe("moved");
    writeFileSync(files().release, "");
    expect(await serverAResult("Late garden note")).toContain("Not done: desktop-d refused it: Travelling lives on server-a now. Put this in your result instead.");
    await expect.poll(async () => (await rows(threadId)).map((line) => line.tool), { timeout: 15_000 }).toContainEqual({ name: expect.stringContaining("Travelling lives on server-a now"), ok: false });
    rmSync(files().release, { force: true });
  }, 120_000);

  it("with the bot's device gone offline mid-turn, reports its memory note as not saved", async () => {
    await desktopDTurn([startOnServerA("Tidy the shed", "away")]);
    expect(await dumpOf("Tidy the shed")).toContain(INSTRUCTION);
    await desktopD.stop();
    await otherOffline(serverA);
    writeFileSync(files().release, "");
    expect(await serverAResult(WHILE_AWAY)).toMatch(recentlyOfflineError("Not done: your memory lives on desktop-d, and desktop-d", ". Put this in your result instead."));
    await desktopD.start();
    const main = (await bots(desktopD)).find((bot) => bot.id === nova)!.threadId;
    await expect.poll(async () => (await messages(desktopD, nova, main)).some((message) => message.role === "user" && message.text?.includes("#Tidy the shed on server-a finished")), { timeout: 60_000 }).toBe(true);
    expect(await memoryText(desktopD, nova)).not.toContain(WHILE_AWAY);
  }, 240_000);

  it("with the bot's device offline, refuses the bot's thread a turn and says why, while a plain thread still runs", async () => {
    const [persona, plain] = (await desktopDTurn([startOnServerA("Water the ferns", "quiet"), startOnServerA("Sweep the porch", "quiet", { plain: true })])).map(threadIdOf);
    await dumpOf("Water the ferns");
    await dumpOf("Sweep the porch");
    await desktopD.stop();
    await otherOffline(serverA);
    const refused = await followUp(persona!, "Now the roses.");
    expect(refused.status).toBe(409);
    expect(await refused.text()).toMatch(recentlyOfflineError("the bot's instructions and memory can't be read: desktop-d", ""));
    expect((await followUp(plain!, "Now the steps.")).status).toBe(202);
    await dumpWith("Now the steps.");
  }, 240_000);
});
