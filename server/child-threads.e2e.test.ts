import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "testing", "fake-claude-cli.ts");
const QUIET = { instanceId: "quiet", model: "claude-opus-5" };
const POLL = { timeout: 30_000, interval: 250 };

type Task = { threadId: string; title: string; parent?: { botId: string; threadId: string }; openedBy?: { botId: string; threadId?: string } };
type Bot = { id: string; name: string; threadId: string; mainThreadId?: string; defaultBot?: unknown; hostsThreads?: true; hidden?: boolean; tasks: Task[] };
type Child = { botId: string; threadId: string; title: string };

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let scratch: string;
let helper: Bot;

const bots = async (server: LinkedServer): Promise<Bot[]> => ((await (await fetch(`${server.url}/api/bots?messages=0`)).json()) as { bots: Bot[] }).bots;
const messages = async (server: LinkedServer, threadId: string): Promise<Array<{ role: string; kind: string; text?: string; threadRef?: Child; from?: { botId: string } }>> =>
  ((await (await fetch(`${server.url}/api/threads/${threadId}/messages?limit=200`)).json()) as { messages: never[] }).messages;

async function childrenOf(server: LinkedServer, parentThreadId: string): Promise<Child[]> {
  return (await bots(server))
    .flatMap((bot) => bot.tasks.filter((task) => (task.parent?.threadId ?? task.openedBy?.threadId) === parentThreadId)
      .map((task) => ({ botId: bot.id, threadId: task.threadId, title: task.title })))
    .sort((a, b) => a.title.localeCompare(b.title));
}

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

async function roomTurn(roomId: string, calls: Array<{ tool: string; arguments: Record<string, unknown> }>): Promise<string[]> {
  const tools = join(scratch, "tools.json"), results = join(scratch, "results.jsonl");
  writeFileSync(tools, JSON.stringify(calls.map((call) => ({ server: "agents", name: call.tool, input: call.arguments }))));
  await runControlDusk(["send-channel", "--channel", roomId, "--text", "Split the release check three ways.", "--url", desktopD.url]);
  await expect.poll(() => existsSync(results) ? readFileSync(results, "utf8").split("\n").filter(Boolean).length : 0, { timeout: 60_000 }).toBeGreaterThanOrEqual(calls.length);
  writeFileSync(tools, "[]");
  return readFileSync(results, "utf8").split("\n").filter(Boolean)
    .map((line) => (JSON.parse(line) as { content: Array<{ text: string }> | string }).content)
    .map((content) => (typeof content === "string" ? content : content.map((part) => part.text).join("\n")));
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "dusk-child-threads-"));
  writeFileSync(join(scratch, "tools.json"), "[]");
  linked = await launchLinkedServers(["desktop-d", "server-a"]);
  [desktopD, serverA] = linked.servers as [LinkedServer, LinkedServer];
  const fake = (environment: Record<string, string>) => ({ driver: "claudeAgent", displayName: "Fixture", config: { cli: FAKE_CLI }, environment });
  const quiet = fake({ FAKE_CLAUDE_TOOL_CALLS: "[]" });
  await engines(desktopD, { claude: fake({ FAKE_CLAUDE_TOOL_CALLS_FILE: join(scratch, "tools.json"), FAKE_CLAUDE_TOOL_RESULTS: join(scratch, "results.jsonl") }), quiet });
  await engines(serverA, { claude: quiet });
  await bothOnline();
  helper = (await bots(desktopD)).find((bot) => bot.defaultBot)!;
}, 180_000);

afterAll(async () => {
  await linked?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}, 60_000);

describe("child threads", () => {
  it("record the thread that started them, on this Device and on another, the same on every desktop and across a restart", async () => {
    const room = (await runControlDusk(["new-channel", "--name", "Release", "--members", helper.id, "--url", desktopD.url]) as { channel: { id: string; activeTaskId: string } }).channel;
    const parent = room.activeTaskId;
    const said = await roomTurn(room.id, [
      { tool: "start_thread", arguments: { title: "Release notes", message: "Check the release notes.", model_selection: QUIET } },
      { tool: "start_thread", arguments: { title: "Changelog", message: "Check the changelog.", model_selection: QUIET } },
      { tool: "start_thread", arguments: { title: "Count files", message: "Do Count files.", device: "server-a" } },
    ]);
    const remote = /thread id: ([\w-]+)/.exec(said[2]!)![1]!;
    const serverAHolder = (await bots(serverA)).find((bot) => bot.hostsThreads)!.id;

    await expect.poll(async () => (await childrenOf(desktopD, parent)).map((child) => [child.title, child.botId]), POLL)
      .toEqual([["Changelog", helper.id], ["Count files", serverAHolder], ["Release notes", helper.id]]);
    const tree = await childrenOf(desktopD, parent);
    expect(tree).toContainEqual({ botId: serverAHolder, threadId: remote, title: "Count files" });
    await expect.poll(() => childrenOf(serverA, parent), POLL).toEqual(tree);

    const listedOnDesktopD = (await bots(desktopD)).find((bot) => bot.id === serverAHolder)!;
    expect(listedOnDesktopD).toMatchObject({ hidden: true, hostsThreads: true });
    expect(listedOnDesktopD.defaultBot).toBeUndefined();
    expect((await bots(desktopD)).filter((bot) => bot.defaultBot).map((bot) => bot.id)).toEqual([helper.id]);

    const chip = (await messages(desktopD, parent)).find((message) => message.threadRef?.threadId === remote);
    expect(chip).toMatchObject({ kind: "activity", threadRef: { botId: serverAHolder, title: "Count files", device: "server-a" }, from: { botId: helper.id } });
    expect((await fetch(`${desktopD.url}/api/bots/${serverAHolder}/tasks/${remote}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(200);
    await expect.poll(async () => (await bots(serverA)).find((bot) => bot.id === serverAHolder)!.threadId, POLL).toBe(remote);
    expect((await bots(serverA)).find((bot) => bot.id === serverAHolder)!.mainThreadId).not.toBe(remote);
    expect((await messages(desktopD, remote)).filter((message) => message.role === "user").map((message) => message.text)).toEqual(["Do Count files."]);

    await Promise.all([desktopD.stop(), serverA.stop()]);
    await Promise.all([desktopD.start(), serverA.start()]);
    await bothOnline();
    await expect.poll(() => childrenOf(desktopD, parent), POLL).toEqual(tree);
    await expect.poll(() => childrenOf(serverA, parent), POLL).toEqual(tree);
  }, 240_000);
});
