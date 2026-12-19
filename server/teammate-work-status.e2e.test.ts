import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const POLL = { timeout: 30_000, interval: 250 };
const ISO = "\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ";
const AGE = "(just now|\\d+ min ago)";

type Turn = { botId: string; threadId: string; planKey?: string; prompt?: unknown; evidence: Array<{ step?: unknown; response?: { result?: { content: Array<{ text: string }> } } }> };
type Bot = { id: string; threadId: string; name: string };
type Entry = { key: string; match: string[]; repeat?: boolean; steps?: unknown[]; reply?: string; gateFile?: string; streamTools?: boolean };
type Row = { id: string; role: string; kind: string; tool?: { name: string } };

let linked: LinkedServers;
let serverA: LinkedServer;
let serverB: LinkedServer;
let planner: Bot;
let archivist: Bot;
const plans = new Map<LinkedServer, Record<string, { script: Entry[] }>>();
const handed: Record<string, { requestId: string; threadId: string }> = {};

async function api(server: LinkedServer, method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, ...(await res.json().catch(() => ({})) as object) };
}
const listed = async (server: LinkedServer, id: string): Promise<(Bot & { deviceOffline?: boolean }) | undefined> => ((await api(server, "GET", "/api/bots?messages=0")).bots as Bot[]).find((one) => one.id === id);
async function newBot(server: LinkedServer, name: string): Promise<Bot> {
  const { id } = (await runControlDusk(["new-bot", "--name", name, "--url", server.url]) as { bot: { id: string } }).bot;
  return (await listed(server, id))!;
}

function script(server: LinkedServer, bot: Bot, ...entries: Entry[]): void {
  const plan = plans.get(server) ?? {};
  plans.set(server, plan);
  (plan[bot.id] ??= { script: [{ key: "anything-else", match: [], repeat: true, reply: "Noted." }] }).script.unshift(...entries);
  writeFileSync(server.planPath, JSON.stringify(plan));
}
const turns = (server: LinkedServer): Turn[] => existsSync(`${server.planPath}.evidence.jsonl`)
  ? readFileSync(`${server.planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Turn) : [];
const turn = (server: LinkedServer, key: string) => turns(server).find((one) => one.planKey === key);
const gate = (name: string) => `${serverB.planPath}.${name}`;
const threadRows = async (server: LinkedServer, threadId: string) => (await api(server, "GET", `/api/threads/${threadId}/messages?limit=200`)).messages as Row[];

async function plannerSays(key: string, steps: unknown[]): Promise<Turn> {
  await runControlDusk(["wait", "--bot", planner.id, "--task", planner.threadId, "--for", "turn", "--timeout", "60", "--url", serverA.url]);
  const text = `Planner step ${key} ${Math.random().toString(36).slice(2, 8)}`;
  script(serverA, planner, { key, match: [text], steps, reply: "Done." });
  expect((await api(serverA, "POST", `/api/bots/${planner.id}/messages`, { text })).status).toBeLessThan(300);
  await vi.waitFor(() => { if (!turn(serverA, key)) throw new Error(`the Planner has not taken the ${key} turn`); }, POLL);
  return turn(serverA, key)!;
}
async function plannerWokenFor(requestId: string): Promise<void> {
  await vi.waitFor(() => {
    if (!turns(serverA).some((one) => one.botId === planner.id && JSON.stringify(one.prompt).includes(` assignment ${requestId}. Read it with assignment_status`))) throw new Error(`the Planner has not been woken for ${requestId}`);
  }, POLL);
}
const said = (one: Turn) => one.evidence.flatMap((entry) => entry.step && entry.response?.result ? [entry.response.result.content.map((part) => part.text).join("\n")] : []);
const firstLine = async (key: string, steps: unknown[]) => said(await plannerSays(key, steps))[0]!.split("\n")[0]!;

async function handOver(key: string, message: string, title: string): Promise<{ requestId: string; threadId: string }> {
  const receipt = JSON.parse(said(await plannerSays(key, [{ arguments: { bot_ids: [archivist.id], message, thread: "new", title } }]))[0]!) as { receipts: Array<{ requestId: string; threadId: string }> };
  return handed[key] = receipt.receipts[0]!;
}
async function startedThere(threadId: string, step = true): Promise<void> {
  await vi.waitFor(async () => {
    const rows = await threadRows(serverB, threadId), asked = rows.findIndex((row) => row.role === "user");
    if (asked < 0 || (step && !rows.slice(asked).some((row) => row.kind === "activity" && row.tool))) throw new Error("the work has not started on server-b yet");
  }, POLL);
}

beforeAll(async () => {
  linked = await launchLinkedServers(["server-a", "server-b"], { scripted: true });
  [serverA, serverB] = linked.servers as [LinkedServer, LinkedServer];
  expect((await api(serverA, "PUT", "/api/home", { home: serverA.id })).status).toBe(200);
  expect((await api(serverB, "PATCH", "/api/config", { threads: { maxConcurrentPerBot: 1 } })).status).toBeLessThan(300);
  planner = await newBot(serverA, "Planner");
  archivist = await newBot(serverB, "Archivist");
  await vi.waitFor(async () => { if ((await listed(serverA, archivist.id))?.deviceOffline !== false) throw new Error("server-a does not list the Archivist yet"); }, POLL);
}, 180_000);

afterAll(async () => {
  await linked?.close();
}, 60_000);

describe("work handed to a bot on another Device", () => {
  it("reads as queued behind what holds it there, then running with its latest step, then completed, each with its times", async () => {
    script(serverB, archivist,
      { key: "shelves", match: ["Sort the shelves 1a1a."], gateFile: gate("shelves"), reply: "Shelves sorted 1a1b." },
      { key: "boxes", match: ["Label the boxes 2b2b."], streamTools: true, steps: [{ tool: "list_bots", arguments: {} }], gateFile: gate("boxes"), reply: "Boxes labelled 2b2c." });
    const shelves = await handOver("hand-shelves", "Sort the shelves 1a1a.", "Shelves");
    await startedThere(shelves.threadId, false);
    const { requestId } = await handOver("hand-boxes", "Label the boxes 2b2b.", "Boxes");
    const status = { tool: "assignment_status", arguments: { id: requestId } };

    expect(await firstLine("status-queued", [status])).toMatch(new RegExp(`^Assignment ${requestId} → @Archivist: queued, not started yet: waits for a free thread slot there, number 1 in line \\(sent ${AGE}\\)$`));

    writeFileSync(gate("shelves"), "");
    await startedThere(handed["hand-boxes"]!.threadId);
    await plannerWokenFor(shelves.requestId);
    expect(await firstLine("status-running", [status])).toMatch(new RegExp(`^Assignment ${requestId} → @Archivist: running \\(sent ${AGE}; started ${AGE}; last step: .+, ${AGE}\\)$`));

    writeFileSync(gate("boxes"), "");
    await vi.waitFor(async () => {
      const rows = (await api(serverA, "GET", `/api/threads/${planner.threadId}/messages?limit=300`)).messages as Array<{ roomRequest?: { id: string; phase: string } }>;
      if (!rows.some((row) => row.roomRequest?.id === requestId && row.roomRequest.phase === "result")) throw new Error("the result is not back on server-a yet");
    }, POLL);
    await plannerWokenFor(requestId);
    expect(await firstLine("status-done", [status])).toMatch(new RegExp(`^Assignment ${requestId} → @Archivist: completed \\(sent ${AGE}; started ${AGE}; ended just now\\)$`));
  }, 240_000);

  it("lists the threads it opened there with their state and last activity, and reads one from server-b with its message times", async () => {
    const { threadId } = handed["hand-boxes"]!;
    const [threads] = said(await plannerSays("threads", [{ tool: "list_threads", arguments: {} }]));
    expect(threads).toContain("Threads you opened on teammates on other devices:");
    expect(threads).toMatch(new RegExp(`- #Boxes \\(on @Archivist on server-b, idle, last activity ${AGE}\\) \\[thread id: ${threadId}\\]`));
    expect(threads).toMatch(new RegExp(`- #Shelves \\(on @Archivist on server-b, idle, last activity ${AGE}\\) \\[thread id: ${handed["hand-shelves"]!.threadId}\\]`));
    expect(threads).not.toContain("incomplete:");

    const [read] = said(await plannerSays("read", [{ tool: "read_thread", arguments: { thread_id: threadId } }]));
    expect(read.split("\n")[0]).toBe(`#Boxes on server-b [thread id: ${threadId}], not running.`);
    expect(read).toMatch(new RegExp(`\\[[\\w-]+ · ${ISO}\\] @Planner: [\\s\\S]*?Label the boxes 2b2b\\.`));
    expect(read).toMatch(new RegExp(`\\[[\\w-]+ · ${ISO}\\] reply: Boxes labelled 2b2c\\.`));
  }, 120_000);

  it("with server-b gone mid-run, says the work is unreachable with when it was last heard and when server-b was last seen, never running", async () => {
    script(serverB, archivist, { key: "index", match: ["Rebuild the index 3c3c."], streamTools: true, steps: [{ tool: "list_bots", arguments: {} }], gateFile: gate("index-never"), reply: "Never." });
    const { requestId, threadId } = await handOver("hand-index", "Rebuild the index 3c3c.", "Index");
    await startedThere(threadId);
    await serverB.stop();
    await vi.waitFor(async () => {
      const view = (await (await fetch(`${serverA.url}/api/devices`)).json()) as DevicesView;
      if (view.devices.find((device) => device.id === serverB.id)?.online !== false) throw new Error("server-a still lists server-b online");
    }, { timeout: 60_000, interval: 500 });
    const offline = `server-b is offline \\(last seen ${ISO}, ${AGE}\\)\\.`;

    expect(await firstLine("status-gone", [{ tool: "assignment_status", arguments: { id: requestId } }]))
      .toMatch(new RegExp(`^Assignment ${requestId} → @Archivist: unreachable: last heard ${ISO}, ${AGE}; ${offline} \\(sent`));

    const [threads] = said(await plannerSays("threads-gone", [{ tool: "list_threads", arguments: {} }]));
    expect(threads).toMatch(new RegExp(`- #Index \\(on @Archivist on server-b, last known running as of ${ISO}, ${AGE}; ${offline}\\) \\[thread id: ${threadId}\\]`));
    expect(threads).toMatch(/\nincomplete: server-b did not answer/);

    const read = await plannerSays("read-gone", [{ tool: "read_thread", arguments: { thread_id: threadId }, expectError: true }]);
    expect(said(read)[0]).toMatch(new RegExp(`^Couldn't read that thread: ${offline}$`));
  }, 180_000);
});
