import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { OFFLINE_WITHIN_MS } from "./device-link/link.ts";
import { launchLinkedServers, recentlyOfflineError, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "testing", "fake-claude-cli.ts");
const CHOSEN = { instanceId: "reviewer", model: "claude-opus-5" };

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let scratch: string;
let desktopDBot: string;
let serverAOwn: Array<{ id: string; hidden?: boolean }>;
const files = () => ({
  tools: join(scratch, "desktop-d-tools.json"), results: join(scratch, "desktop-d-results.jsonl"), desktopDDumps: join(scratch, "desktop-d-dumps"),
  release: join(scratch, "server-a-release"), serverADumps: join(scratch, "server-a-dumps"),
});

type Task = { threadId: string; title: string; busy?: boolean; hostedOn?: string; modelSelection?: { instanceId: string; model: string } };
type Bot = { id: string; name: string; threadId: string; hidden?: boolean; tasks: Task[] };

const bots = async (server: LinkedServer): Promise<Bot[]> => ((await (await fetch(`${server.url}/api/bots?messages=0`)).json()) as { bots: Bot[] }).bots;
const serverARecords = async (): Promise<Bot[]> => ((await (await fetch(`${serverA.url}/api/bots?messages=0`, { headers: { "x-dusk-own-only": "1" } })).json()) as { bots: Bot[] }).bots;
const serverATasks = async (): Promise<Task[]> => (await bots(serverA)).flatMap((bot) => bot.tasks.filter((task) => task.hostedOn === serverA.id));
const serverATitles = async () => (await serverATasks()).map((task) => task.title);
const messages = async (server: LinkedServer, botId: string, threadId: string): Promise<Array<{ role: string; kind: string; text?: string }>> =>
  ((await runControlDusk(["messages", "--bot", botId, "--task", threadId, "--limit", "200", "--url", server.url])) as { messages: never[] }).messages;

async function engines(server: LinkedServer, instances: Record<string, unknown>): Promise<void> {
  await server.stop();
  writeFileSync(join(server.dataDir, "config.json"), JSON.stringify({ language: "en", instances }));
  await server.start();
}

async function bothOnline(): Promise<void> {
  await vi.waitFor(async () => {
    const views = await Promise.all([desktopD, serverA].map(async (server) => (await (await fetch(`${server.url}/api/devices`)).json()) as DevicesView));
    expect(views.every((view) => view.devices.every((device) => device.online))).toBe(true);
  }, { timeout: 20_000, interval: 250 });
}

async function desktopDTurn(calls: Array<{ tool: string; arguments?: Record<string, unknown> }>): Promise<string[]> {
  const { tools, results } = files();
  writeFileSync(tools, JSON.stringify(calls.map((call) => ({ server: "agents", name: call.tool, input: call.arguments ?? {} }))));
  const before = existsSync(results) ? readFileSync(results, "utf8").split("\n").filter(Boolean).length : 0;
  const main = (await bots(desktopD)).find((bot) => bot.id === desktopDBot)!.threadId;
  await runControlDusk(["send", "--bot", desktopDBot, "--text", "Take the next scripted step.", "--url", desktopD.url]);
  await expect.poll(() => existsSync(results) ? readFileSync(results, "utf8").split("\n").filter(Boolean).length : 0, { timeout: 60_000 }).toBeGreaterThanOrEqual(before + calls.length);
  writeFileSync(tools, "[]");
  await runControlDusk(["wait", "--bot", desktopDBot, "--task", main, "--timeout", "60", "--url", desktopD.url]);
  return readFileSync(results, "utf8").split("\n").filter(Boolean).slice(before)
    .map((line) => (JSON.parse(line) as { content: Array<{ text: string }> | string }).content)
    .map((content) => (typeof content === "string" ? content : content.map((part) => part.text).join("\n")));
}

const startOnServerA = (title: string, extra: Record<string, unknown> = {}) =>
  ({ tool: "start_thread", arguments: { title, message: `Do ${title}.`, device: "server-a", model_selection: CHOSEN, ...extra } });

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "dusk-remote-threads-"));
  const { tools, results, desktopDDumps, release, serverADumps } = files();
  writeFileSync(tools, "[]");
  for (const dir of [desktopDDumps, serverADumps]) mkdirSync(dir);
  linked =await launchLinkedServers(["desktop-d", "server-a"]);
  [desktopD, serverA] = linked.servers as [LinkedServer, LinkedServer];
  const fake = (environment: Record<string, string>) => ({ driver: "claudeAgent", displayName: "Fixture", config: { cli: FAKE_CLI }, environment });
  await engines(desktopD, { claude: fake({ FAKE_CLAUDE_TOOL_CALLS_FILE: tools, FAKE_CLAUDE_TOOL_RESULTS: results, FAKE_CLAUDE_DUMP_DIR: desktopDDumps }) });
  await engines(serverA, { claude: fake({ FAKE_CLAUDE_MODE: "hang", FAKE_CLAUDE_RELEASE: release }), reviewer: fake({ FAKE_CLAUDE_MODE: "hang", FAKE_CLAUDE_RELEASE: release, FAKE_CLAUDE_DUMP_DIR: serverADumps }) });
  await bothOnline();
  const patched = await fetch(`${serverA.url}/api/config`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ threads: { maxConcurrentPerBot: 16 } }) });
  expect(patched.status).toBe(200);
  desktopDBot = (await bots(desktopD))[0]!.id;
  serverAOwn = (await serverARecords()).map((bot) => ({ id: bot.id, hidden: bot.hidden }));
}, 180_000);

afterAll(async () => {
  await linked?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}, 60_000);

describe("threads on another device", () => {
  it("at Ask, shows a card naming the Device and the thread, and starts nothing there until the person allows it", async () => {
    const patch = (approvalMode: string) => fetch(`${desktopD.url}/api/bots/${desktopDBot}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalMode, applyToAllThreads: true }) });
    const main = (await bots(desktopD)).find((bot) => bot.id === desktopDBot)!.threadId;
    type Card = { tool?: string; title: string; subtitle: string; requestId: string; answered?: string };
    const openCard = async () => ((await (await fetch(`${desktopD.url}/api/threads/${main}/messages?limit=200`)).json()) as { messages: Array<{ card?: Card }> }).messages
      .map((message) => message.card).find((card) => card?.tool === "device_thread" && !card.answered);
    const answer = async (behavior: "allow" | "deny") => {
      await expect.poll(openCard, { timeout: 60_000 }).toBeDefined();
      const card = (await openCard())!;
      expect(card).toMatchObject({ title: "server-a", subtitle: "#Asked first\n\nDo Asked first." });
      expect(await serverATitles()).not.toContain("Asked first");
      await fetch(`${desktopD.url}/api/threads/${main}/respond`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: card.requestId, behavior }) });
    };
    expect((await patch("ask")).status).toBe(200);
    rmSync(files().release, { force: true });
    try {
      const [denied] = await Promise.all([desktopDTurn([startOnServerA("Asked first")]), answer("deny")]).then(([texts]) => texts);
      expect(denied).toContain("The person did not allow starting #Asked first on server-a, so it did not start.");
      expect(await serverATitles()).not.toContain("Asked first");

      const [allowed] = await Promise.all([desktopDTurn([startOnServerA("Asked first")]), answer("allow")]).then(([texts]) => texts);
      expect(allowed).toMatch(/^Started thread #Asked first on server-a/);
      await expect.poll(serverATitles, { timeout: 15_000 }).toContain("Asked first");
    } finally {
      writeFileSync(files().release, "");
      expect((await patch("full")).status).toBe(200);
    }
    await expect.poll(async () => (await messages(desktopD, desktopDBot, main)).some((message) => message.role === "user" && message.text?.includes("#Asked first on server-a finished")), { timeout: 30_000 }).toBe(true);
    await runControlDusk(["wait", "--bot", desktopDBot, "--task", main, "--timeout", "60", "--url", desktopD.url]);
    rmSync(files().release, { force: true });
  }, 240_000);

  it("runs on the other Device with the chosen harness and model, is listed with its Device and state, and resumes its starter with the result", async () => {
    const [started] = await desktopDTurn([startOnServerA("Count files")]);
    expect(started).toMatch(/^Started thread #Count files on server-a \[thread id: [\w-]+\]\. It is running now\./);
    const threadId = /thread id: ([\w-]+)/.exec(started!)![1]!;

    await expect.poll(async () => (await bots(serverA)).find((bot) => bot.tasks.some((task) => task.threadId === threadId)), { timeout: 15_000 })
      .toMatchObject({ id: desktopDBot, tasks: expect.arrayContaining([expect.objectContaining({ threadId, title: "Count files", busy: true, modelSelection: CHOSEN, hostedOn: serverA.id })]) });
    expect((await serverARecords()).map((bot) => ({ id: bot.id, hidden: bot.hidden }))).toEqual(serverAOwn);
    await expect.poll(() => existsSync(files().serverADumps) ? readdirSync(files().serverADumps).length : 0, { timeout: 30_000 }).toBeGreaterThan(0);
    const dump = JSON.parse(readFileSync(join(files().serverADumps, readdirSync(files().serverADumps)[0]!), "utf8")) as { argv: string[] };
    expect(dump.argv[dump.argv.indexOf("--model") + 1]).toBe(CHOSEN.model);
    await expect.poll(async () => (await messages(serverA, desktopDBot, threadId).catch(() => [])).filter((message) => message.role === "user").map((message) => message.text), { timeout: 10_000 }).toEqual(["Do Count files."]);

    expect((await desktopDTurn([{ tool: "list_threads" }]))[0]).toMatch(new RegExp(`#Count files \\(on device server-a, running, last activity just now\\) \\[thread id: ${threadId}\\]`));

    writeFileSync(files().release, "");
    const main = (await bots(desktopD)).find((bot) => bot.id === desktopDBot)!.threadId;
    await expect.poll(async () => (await messages(desktopD, desktopDBot, main)).some((message) => message.role === "user" && message.text?.includes(`#Count files on server-a finished [thread id: ${threadId}]:\n\nreleased`)), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => readdirSync(files().desktopDDumps).map((name) => JSON.stringify((JSON.parse(readFileSync(join(files().desktopDDumps, name), "utf8")) as { prompt: unknown }).prompt))
      .some((prompt) => prompt.includes(`#Count files on server-a finished [thread id: ${threadId}]:\\n\\nreleased`)), { timeout: 30_000 }).toBe(true);
    await runControlDusk(["wait", "--bot", desktopDBot, "--task", main, "--timeout", "60", "--url", desktopD.url]);
    expect((await desktopDTurn([{ tool: "list_threads" }]))[0]).toMatch(new RegExp(`#Count files \\(on device server-a, done, last activity just now\\) \\[thread id: ${threadId}\\]`));
  }, 180_000);

  it("runs 16 of 20 threads on one Device at once and queues 4, which start as the others finish", async () => {
    rmSync(files().release, { force: true });
    const titles = Array.from({ length: 20 }, (_, index) => `Batch ${index + 1}`);
    const started = await desktopDTurn(titles.map((title) => startOnServerA(title)));
    expect(started.filter((text) => text.includes("It is running now"))).toHaveLength(16);
    expect(started.filter((text) => text.includes("waits in line"))).toHaveLength(4);
    const ids = started.map((text) => /thread id: ([\w-]+)/.exec(text)![1]!);

    const batch = async () => (await serverATasks()).filter((task) => ids.includes(task.threadId));
    await expect.poll(async () => (await batch()).filter((task) => task.busy).length, { timeout: 15_000 }).toBe(16);
    const listed = (await desktopDTurn([{ tool: "list_threads" }]))[0]!;
    expect(listed.match(/#Batch \d+ \(on device server-a, running, last activity just now\)/g)).toHaveLength(16);
    expect(listed.match(/#Batch \d+ \(on device server-a, queued, last activity just now\)/g)).toHaveLength(4);
    const queued = titles.filter((title) => listed.includes(`#${title} (on device server-a, queued, last activity just now)`));

    writeFileSync(files().release, "");
    for (const title of queued) {
      const task = (await batch()).find((one) => one.title === title)!;
      await expect.poll(async () => (await messages(serverA, desktopDBot, task.threadId)).some((message) => message.role === "bot" && message.text === "released"), { timeout: 60_000 }).toBe(true);
    }
    await expect.poll(async () => (await batch()).filter((task) => task.busy).length, { timeout: 60_000 }).toBe(0);
    await expect.poll(async () => ((await desktopDTurn([{ tool: "list_threads" }]))[0]!.match(/#Batch \d+ \(on device server-a, done, last activity just now\)/g) ?? []).length, { timeout: 60_000 }).toBe(20);
  }, 300_000);

  it("gives each of two bots 16 slots on the same device", async () => {
    for (const name of ["First", "Second"]) await runControlDusk(["new-bot", "--name", name, "--url", desktopD.url]);
    const pair = (await bots(desktopD)).filter((bot) => ["First", "Second"].includes(bot.name));
    expect(pair).toHaveLength(2);
    rmSync(files().release, { force: true });
    try {
      for (const { id, threadId } of pair) {
        for (let i = 0; i < 17; i++) {
          const response = await fetch(`${desktopD.url}/api/bots/${id}/device-threads`, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device: serverA.id, threadId, message: `Work ${i}` }),
          });
          expect(await response.json()).toMatchObject({ state: i < 16 ? "running" : "queued" });
        }
      }
      await expect.poll(async () => (await serverATasks()).filter((task) => task.busy).length, { timeout: 15_000 }).toBe(32);
    } finally {
      writeFileSync(files().release, "");
    }
    await expect.poll(async () => (await serverATasks()).some((task) => task.busy), { timeout: 60_000 }).toBe(false);
  }, 300_000);

  it("takes an earlier version's hidden holder away on restart, its threads still opening and running as their bot's", async () => {
    const main = (await bots(desktopD)).find((bot) => bot.id === desktopDBot)!.threadId;
    const started = await fetch(`${desktopD.url}/api/bots/${desktopDBot}/device-threads`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device: serverA.id, threadId: main, message: "Do Older version." }) });
    const { threadId } = (await started.json()) as { threadId: string };
    const finished = async () => (await messages(desktopD, desktopDBot, main)).filter((message) => message.role === "user" && message.text?.includes(`#Do Older version. on server-a finished [thread id: ${threadId}]`)).length;
    await expect.poll(finished, { timeout: 30_000 }).toBe(1);
    await runControlDusk(["wait", "--bot", desktopDBot, "--task", main, "--timeout", "60", "--url", desktopD.url]);

    await serverA.stop();
    const threadsFile = join(serverA.dataDir, "remote-threads.json"), botsFile = join(serverA.dataDir, "bots.json");
    const saved = JSON.parse(readFileSync(threadsFile, "utf8")) as { hosted: Array<Record<string, unknown> & { task: object }> };
    const holder = {
      id: "legacy-holder", threadId: "legacy-holder-main", name: "Threads from other devices", title: "", description: "", soul: "", notifications: true, color: "green", unread: false,
      modelSelection: CHOSEN, resumeCursors: {}, createdAt: Date.now(), cloudBackend: "vps", hidden: true, hostsThreads: true, tasks: saved.hosted.map((row) => row.task),
    };
    writeFileSync(threadsFile, JSON.stringify({ ...saved, hosted: saved.hosted.map(({ task: _task, botName: _name, computerAllowed: _computer, ...row }) => ({ ...row, botId: holder.id })) }));
    writeFileSync(botsFile, JSON.stringify([...JSON.parse(readFileSync(botsFile, "utf8")) as unknown[], holder]));
    await serverA.start();
    await bothOnline();

    expect((await serverARecords()).map((bot) => ({ id: bot.id, hidden: bot.hidden }))).toEqual(serverAOwn);
    expect(readFileSync(botsFile, "utf8")).not.toContain(holder.id);
    for (const server of [desktopD, serverA]) {
      await expect.poll(async () => (await bots(server)).filter((bot) => bot.tasks.some((task) => task.threadId === threadId)).map((bot) => bot.id), { timeout: 30_000 }).toEqual([desktopDBot]);
      expect((await messages(server, desktopDBot, threadId)).map((message) => message.text)).toEqual(expect.arrayContaining(["Do Older version.", "released"]));
    }
    const sent = await fetch(`${desktopD.url}/api/bots/${desktopDBot}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ threadId, text: "Once more." }) });
    expect(sent.status).toBeLessThan(300);
    await expect.poll(finished, { timeout: 60_000 }).toBe(2);
    await runControlDusk(["wait", "--bot", desktopDBot, "--task", main, "--timeout", "60", "--url", desktopD.url]);
  }, 240_000);

  it("refuses to start a thread on an offline Device, naming it", async () => {
    await serverA.stop();
    await expect.poll(async () => ((await (await fetch(`${desktopD.url}/api/devices`)).json()) as DevicesView).devices.find((device) => !device.self)?.online, { timeout: OFFLINE_WITHIN_MS + 2_000 }).toBe(false);
    const [refused] = await desktopDTurn([startOnServerA("While away")]);
    expect(refused).toMatch(recentlyOfflineError("server-a", ". Online now: desktop-d (this device)."));
  }, 120_000);
});
