import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { launchLinkedServers, recentlyOfflineError, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";
import { ownTurnText } from "./testing/room-handoff-agent.ts";

const POLL = { timeout: 30_000, interval: 250 };
const SOUL = "Always sign off as the archivist 5d1e.";

type Turn = { botId: string; threadId: string; planKey?: string; system: string; prompt: unknown; evidence: Array<{ step?: unknown; response?: { result?: { content: Array<{ text: string }>; isError?: boolean } } }> };
type Bot = { id: string; threadId: string; name: string; deviceOffline?: boolean };
type Entry = { key: string; match: string[]; repeat?: boolean; steps?: unknown[]; reply?: string; gateFile?: string };

let linked: LinkedServers;
let serverA: LinkedServer;
let serverB: LinkedServer;
let planner: Bot;
let narrow: Bot;
let archivist: Bot;
let courier: Bot;
let helper: Bot;
let scribe: Bot;
const plans = new Map<LinkedServer, Record<string, { script: Entry[] }>>();

async function api(server: LinkedServer, method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, ...(await res.json().catch(() => ({})) as object) };
}
const listed = async (server: LinkedServer, id: string): Promise<Bot | undefined> => ((await api(server, "GET", "/api/bots?messages=0")).bots as Bot[]).find((one) => one.id === id);
async function newBot(server: LinkedServer, name: string): Promise<Bot> {
  const { id } = (await runControlDusk(["new-bot", "--name", name, "--url", server.url]) as { bot: { id: string } }).bot;
  return (await listed(server, id))!;
}

function script(server: LinkedServer, bot: Bot, ...entries: Entry[]): void {
  const plan = plans.get(server) ?? {};
  plans.set(server, plan);
  (plan[bot.id] ??= { script: [{ key: "anything-else", match: [], repeat: true, reply: "Nothing to add." }] }).script.unshift(...entries);
  writeFileSync(server.planPath, JSON.stringify(plan));
}
const turns = (server: LinkedServer): Turn[] => existsSync(`${server.planPath}.evidence.jsonl`)
  ? readFileSync(`${server.planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Turn) : [];
const turn = (server: LinkedServer, key: string) => turns(server).find((one) => one.planKey === key);
function assignment(server: LinkedServer, id: string): { status: string } | undefined {
  const db = new DatabaseSync(join(server.dataDir, "runtime.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT json FROM assignments WHERE id = ?").get(id) as { json: string } | undefined;
    return row && JSON.parse(row.json);
  } finally {
    db.close();
  }
}
const replies = (one: Turn) => one.evidence.flatMap((entry) => entry.step && entry.response?.result ? [{ text: entry.response.result.content.map((part) => part.text).join("\n"), error: entry.response.result.isError === true }] : []);

async function say(server: LinkedServer, bot: Bot, text: string, key: string, untilIdle = true): Promise<Turn> {
  expect((await api(server, "POST", `/api/bots/${bot.id}/messages`, { text })).status).toBeLessThan(300);
  await vi.waitFor(() => { if (!turn(server, key)) throw new Error(`${bot.name} has not taken the ${key} turn`); }, POLL);
  if (untilIdle) await runControlDusk(["wait", "--bot", bot.id, "--task", bot.threadId, "--timeout", "60", "--url", server.url]);
  return turn(server, key)!;
}

beforeAll(async () => {
  linked = await launchLinkedServers(["server-a", "server-b"], { scripted: true });
  [serverA, serverB] = linked.servers as [LinkedServer, LinkedServer];
  expect((await api(serverA, "PUT", "/api/home", { home: serverA.id })).status).toBe(200);
  planner = await newBot(serverA, "Planner");
  narrow = await newBot(serverA, "Narrow");
  helper = await newBot(serverA, "Helper");
  scribe = await newBot(serverA, "Scribe");
  archivist = await newBot(serverB, "Archivist");
  courier = await newBot(serverB, "Courier");
  expect((await api(serverB, "PATCH", `/api/bots/${archivist.id}`, { soul: SOUL })).status).toBe(200);
  expect((await api(serverA, "PATCH", `/api/bots/${narrow.id}`, { peers: [archivist.id] })).status).toBe(200);
  await vi.waitFor(async () => {
    for (const id of [archivist.id, courier.id]) if ((await listed(serverA, id))?.deviceOffline !== false) throw new Error("server-a does not list server-b's bots yet");
  }, POLL);
}, 180_000);

afterAll(async () => {
  await linked?.close();
}, 60_000);

describe("teammates on another Device", () => {
  it("lists a bot that lives on another Device, named with that Device", async () => {
    script(serverA, planner, { key: "list", match: ["Check the team 1f3a"], steps: [{ tool: "list_bots", arguments: {} }], reply: "Listed." });
    const [listedText] = replies(await say(serverA, planner, "Check the team 1f3a", "list")).map((one) => one.text);
    expect(listedText).toMatch(new RegExp(`^- Archivist \\[id: ${archivist.id}\\] · server-b · idle`, "m"));
    expect(listedText).toMatch(new RegExp(`^- Narrow \\[id: ${narrow.id}\\] · server-a · idle`, "m"));
  }, 120_000);

  it("hands work to it, runs it there as that bot, and resumes the asking conversation with its result; a follow-up reaches the same thread", async () => {
    script(serverB, archivist,
      { key: "count", match: ["Count the ledger lines 4a7c."], reply: "The ledger has 12 lines 9b3f." },
      { key: "margins", match: ["And the margins 6e2a."], reply: "The margins are wide 1c8d." });
    script(serverA, planner,
      { key: "hand", match: ["Hand the ledger over 2b7e"], steps: [{ arguments: { bot_ids: [archivist.id], message: "Count the ledger lines 4a7c.", thread: "new", title: "Ledger count" } }], reply: "Handed over." },
      { key: "back", match: ["The ledger has 12 lines 9b3f."], reply: "Archivist counted 12 lines." },
      { key: "follow", match: ["Ask about the margins 8d4c"], steps: [], reply: "Asked." },
      { key: "back-again", match: ["The margins are wide 1c8d."], reply: "Archivist says the margins are wide." });

    const handed = await say(serverA, planner, "Hand the ledger over 2b7e", "hand");
    const receipt = JSON.parse(replies(handed)[0]!.text) as { receipts: Array<{ threadId: string; requestId: string; outcome: string; detail: string }> };
    expect(receipt.receipts[0]).toMatchObject({ outcome: "started", detail: expect.stringContaining("on server-b; Archivist starts it there now") });
    const { threadId, requestId } = receipt.receipts[0]!;

    await vi.waitFor(() => { if (!turn(serverB, "count")) throw new Error("the Archivist has not run on server-b"); }, POLL);
    const ran = turn(serverB, "count")!;
    expect(ran).toMatchObject({ botId: archivist.id, threadId });
    expect(ran.system).toContain(SOUL);
    expect(turns(serverA).some((one) => one.botId === archivist.id)).toBe(false);

    await vi.waitFor(() => { if (!turn(serverA, "back")) throw new Error("the Planner was not resumed with the result"); }, POLL);
    expect(turn(serverA, "back")!.threadId).toBe(planner.threadId);
    expect(ownTurnText(turn(serverA, "back")!.prompt)).toMatch(/@Archivist finished assignment \S+\. Read it with assignment_status/);
    const resultRow = ((await api(serverA, "GET", `/api/threads/${planner.threadId}/messages?limit=300`)).messages as Array<{ roomRequest?: { id: string; phase: string }; tool?: unknown }>)
      .find((one) => one.roomRequest?.id === requestId && one.roomRequest.phase === "result");
    expect(resultRow?.tool).toEqual({ name: "Archivist replied", ok: true, output: "The ledger has 12 lines 9b3f." });

    await runControlDusk(["wait", "--bot", planner.id, "--task", planner.threadId, "--timeout", "60", "--url", serverA.url]);
    plans.get(serverA)![planner.id]!.script.find((entry) => entry.key === "follow")!.steps = [{ arguments: { bot_ids: [archivist.id], message: "And the margins 6e2a.", thread: threadId } }];
    writeFileSync(serverA.planPath, JSON.stringify(plans.get(serverA)));
    await say(serverA, planner, "Ask about the margins 8d4c", "follow");
    await vi.waitFor(() => { if (!turn(serverB, "margins")) throw new Error("the follow-up did not reach the Archivist"); }, POLL);
    expect(turn(serverB, "margins")).toMatchObject({ botId: archivist.id, threadId });
    await vi.waitFor(() => { if (!turn(serverA, "back-again")) throw new Error("the Planner was not resumed with the follow-up's result"); }, POLL);
    expect(ownTurnText(turn(serverA, "back-again")!.prompt)).toMatch(/@Archivist finished assignment \S+\. Read it with assignment_status/);

    await runControlDusk(["wait", "--bot", planner.id, "--task", planner.threadId, "--timeout", "60", "--url", serverA.url]);
    script(serverA, planner, { key: "recall", match: ["What did the Archivist count 3d3d"], reply: "12 lines." });
    const followAsk = ((await api(serverA, "GET", `/api/threads/${planner.threadId}/messages?limit=300`)).messages as Array<{ id: string; role: string; text?: string }>)
      .findLast((one) => one.role === "user" && one.text === "Ask about the margins 8d4c")!;
    expect((await api(serverA, "POST", `/api/bots/${planner.id}/messages/${followAsk.id}/edit`, { threadId: planner.threadId, text: "What did the Archivist count 3d3d" })).status).toBeLessThan(300);
    await vi.waitFor(() => { if (!turn(serverA, "recall")) throw new Error("the Planner did not take the recall turn"); }, POLL);
    const replayed = JSON.stringify(turn(serverA, "recall")!.prompt);
    expect(replayed).toContain("@Archivist (bot)");
    expect(replayed).toContain("The ledger has 12 lines 9b3f.");
    expect(replayed).not.toContain("Teammate result withheld");
  }, 240_000);

  it("closes the work thread it opened on the other Device once that work's result is back", async () => {
    script(serverB, archivist, { key: "tally", match: ["Tally the shelf 7e1f."], reply: "The shelf holds 9 boxes 2d6a." });
    script(serverA, planner,
      { key: "tally-hand", match: ["Get the shelf tallied 4c0b"], steps: [{ arguments: { bot_ids: [archivist.id], message: "Tally the shelf 7e1f." } }], reply: "Handed over." },
      { key: "tally-back", match: ["The shelf holds 9 boxes 2d6a."], reply: "Archivist tallied 9 boxes." });
    const handed = JSON.parse(replies(await say(serverA, planner, "Get the shelf tallied 4c0b", "tally-hand"))[0]!.text) as { receipts: Array<{ threadId: string }> };
    const { threadId } = handed.receipts[0]!;
    type Task = { threadId: string; openedBy?: { kind?: string; botId: string }; closedBy?: { botId: string; name: string } };
    const workThread = async () => ((await listed(serverB, archivist.id)) as Bot & { tasks: Task[] }).tasks.find((task) => task.threadId === threadId);
    expect(await workThread()).toMatchObject({ openedBy: { kind: "work", botId: planner.id } });

    await vi.waitFor(() => { if (!turn(serverA, "tally-back")) throw new Error("the Planner was not resumed with the tally"); }, POLL);
    const closed = await vi.waitFor(async () => {
      const task = await workThread();
      if (!task?.closedBy) throw new Error("the work thread on server-b is still open");
      return task;
    }, POLL);
    expect(closed.closedBy).toMatchObject({ botId: planner.id, name: "Planner" });
  }, 120_000);

  it("answers the question its work there waits on, and that work carries on with the answer in its thread", async () => {
    const gate = `${serverB.planPath}.asked`;
    script(serverB, archivist,
      { key: "ask", match: ["Find the ledger 3a9d."], gateFile: gate, reply: "NEEDS INPUT: Which ledger year 7f2c?" },
      { key: "answered", match: ["The 2025 ledger 0d3b."], reply: "The 2025 ledger has 40 lines 6c6c." });
    script(serverA, planner,
      { key: "ask-hand", match: ["Find the ledger over 5f1a"], steps: [{ arguments: { bot_ids: [archivist.id], message: "Find the ledger 3a9d.", thread: "new", title: "Ledger find" } }], reply: "Handed over." },
      { key: "answer-back", match: ["The 2025 ledger has 40 lines 6c6c."], reply: "Archivist found 40 lines." });
    const handed = JSON.parse(replies(await say(serverA, planner, "Find the ledger over 5f1a", "ask-hand", false))[0]!.text) as { receipts: Array<{ requestId: string; threadId: string }> };
    const { requestId, threadId } = handed.receipts[0]!;
    script(serverA, planner, { key: "answer", match: [`Assignment ${requestId} (@Archivist) is blocked on a question`], steps: [{ arguments: { bot_ids: [archivist.id], message: "The 2025 ledger 0d3b.", answers: requestId } }], reply: "Answered." });
    writeFileSync(gate, "");

    await vi.waitFor(() => { if (!turn(serverA, "answer")) throw new Error("the Planner was not asked the Archivist's question"); }, POLL);
    expect(JSON.parse(replies(turn(serverA, "answer")!)[0]!.text).receipts[0]).toMatchObject({ outcome: "injected", requestId, detail: expect.stringContaining('answered its question "Which ledger year 7f2c?"') });
    await vi.waitFor(() => { if (!turn(serverB, "answered")) throw new Error("the answer did not reach the Archivist's work"); }, POLL);
    expect(turn(serverB, "ask")).toMatchObject({ botId: archivist.id, threadId });
    expect(turn(serverB, "answered")).toMatchObject({ botId: archivist.id, threadId });
    const cards = ((await api(serverB, "GET", `/api/threads/${threadId}/messages?limit=200`)).messages as Array<{ card?: { subtitle?: string; answeredText?: string } }>).flatMap((one) => one.card ? [one.card] : []);
    expect(cards).toContainEqual(expect.objectContaining({ subtitle: "Which ledger year 7f2c?", answeredText: "The 2025 ledger 0d3b." }));
    await vi.waitFor(() => { if (!turn(serverA, "answer-back")) throw new Error("the Planner was not resumed with the answered work's result"); }, POLL);
  }, 180_000);

  it("when the person answers that question on the other Device, the work there carries on and its result settles the assignment", async () => {
    const gate = `${serverB.planPath}.asked-person`;
    script(serverB, archivist,
      { key: "ask-person", match: ["Find the payroll ledger 2c2c."], gateFile: gate, reply: "NEEDS INPUT: Which of your accounts holds the payroll ledger 8e8e?" },
      { key: "person-answered", match: ["The family account 4b4b."], reply: "The payroll ledger has 33 lines 7a7a." });
    script(serverA, planner,
      { key: "person-hand", match: ["Payroll check, use a teammate 9c9c"], steps: [{ arguments: { bot_ids: [archivist.id], message: "Find the payroll ledger 2c2c.", thread: "new", title: "Payroll find" } }], reply: "Handed over." },
      { key: "person-back", match: ["The payroll ledger has 33 lines 7a7a."], reply: "Archivist found 33 lines." });
    const handed = JSON.parse(replies(await say(serverA, planner, "Payroll check, use a teammate 9c9c", "person-hand", false))[0]!.text) as { receipts: Array<{ threadId: string; requestId: string }> };
    const { threadId, requestId } = handed.receipts[0]!;
    writeFileSync(gate, "");
    await vi.waitFor(() => { if (assignment(serverA, requestId)?.status !== "needs_input") throw new Error("the assignment on server-a does not wait on the question yet"); }, POLL);
    type Row = { kind: string; text?: string; tool?: { name: string; output?: string }; threadRef?: { threadId: string } };
    const plannerRows = async () => (await api(serverA, "GET", `/api/threads/${planner.threadId}/messages?limit=300`)).messages as Row[];
    const noteAt = async () => (await plannerRows()).findIndex((one) => one.kind === "activity" && one.threadRef?.threadId === threadId
      && one.tool?.name === "Archivist needs your input: Which of your accounts holds the payroll ledger 8e8e?");
    await vi.waitFor(async () => { if (await noteAt() < 0) throw new Error("the Planner's chat shows no note that the Archivist needs the person's input"); }, POLL);

    type Card = { requestId: string; subtitle?: string; answered?: string };
    const card = await vi.waitFor(async () => {
      const found = ((await api(serverB, "GET", `/api/threads/${threadId}/messages?limit=200`)).messages as Array<{ card?: Card }>)
        .find((one) => one.card?.subtitle?.includes("8e8e") && !one.card.answered)?.card;
      if (!found) throw new Error("the Archivist's question card is not on server-b yet");
      return found;
    }, POLL);
    expect((await api(serverB, "POST", `/api/threads/${threadId}/respond`, { requestId: card.requestId, behavior: "answer", message: "The family account 4b4b." })).status).toBe(200);

    await vi.waitFor(() => { if (!turn(serverB, "person-answered")) throw new Error("the person's answer did not reach the Archivist's work"); }, POLL);
    expect(turn(serverB, "person-answered")).toMatchObject({ botId: archivist.id, threadId });
    await vi.waitFor(() => { if (!turn(serverA, "person-back")) throw new Error("the Planner was not resumed with the result of the work the person answered"); }, POLL);
    const rows = await plannerRows();
    const resumedAt = rows.findIndex((one) => one.kind === "text" && one.text === "Archivist found 33 lines.");
    expect(resumedAt).toBeGreaterThan(await noteAt());
    expect(turns(serverB).filter((one) => one.botId === archivist.id && one.threadId === threadId).map((one) => one.planKey)).toEqual(["ask-person", "person-answered"]);
  }, 180_000);

  it("keeps a bot set to talk only to certain bots to those, on any Device", async () => {
    script(serverA, narrow,
      { key: "narrow-list", match: ["Check the team 7c1b"], steps: [{ tool: "list_bots", arguments: {} }], reply: "Listed." },
      { key: "narrow-send", match: ["Send it to the courier 3e9f"], steps: [{ arguments: { bot_ids: [courier.id], message: "Carry the parcel 5a2d." }, expectError: true }], reply: "Refused." });
    const [listedText] = replies(await say(serverA, narrow, "Check the team 7c1b", "narrow-list")).map((one) => one.text);
    expect(listedText).toContain(`Archivist [id: ${archivist.id}`);
    expect(listedText).not.toContain("Courier");
    expect(listedText).not.toContain("Planner");

    const [refused] = replies(await say(serverA, narrow, "Send it to the courier 3e9f", "narrow-send"));
    expect(refused).toMatchObject({ error: true, text: expect.stringContaining("Courier is not one of the bots Narrow is set to talk to") });
    expect(turns(serverB).some((one) => one.botId === courier.id)).toBe(false);
  }, 120_000);

  it("has no hand-off depth limit across Devices: a chain past four hops, back to a bot already in it, runs and reports back", async () => {
    const hop = (key: string, match: string, to: Bot, message: string, more: Record<string, unknown> = {}): Entry =>
      ({ key, match: [match], steps: [{ arguments: { bot_ids: [to.id], message, thread: "new" }, ...more }], reply: `${key} handed on.` });
    script(serverA, planner, hop("hop0", "Start the chain 6b1d", archivist, "Chain hop one 1a1a."), { key: "chain-back", match: ["@Archivist (bot) · report on assignment"], reply: "The chain is done." });
    script(serverB, archivist, hop("hop1", "Chain hop one 1a1a.", helper, "Chain hop two 2b2b."), { key: "hop5", match: ["Chain hop five 5e5e."], reply: "Chain hop five done." });
    script(serverA, helper, hop("hop2", "Chain hop two 2b2b.", courier, "Chain hop three 3c3c."));
    script(serverB, courier, hop("hop3", "Chain hop three 3c3c.", scribe, "Chain hop four 4d4d."));
    script(serverA, scribe, hop("hop4", "Chain hop four 4d4d.", archivist, "Chain hop five 5e5e."));

    await say(serverA, planner, "Start the chain 6b1d", "hop0");
    await vi.waitFor(() => { if (!turn(serverB, "hop5")) throw new Error("the chain has not reached its fifth hop"); }, { ...POLL, timeout: 60_000 });
    for (const key of ["hop1", "hop2", "hop3", "hop4"]) expect(replies(turn(key === "hop2" || key === "hop4" ? serverA : serverB, key)!)[0]!.error, key).toBe(false);
    await vi.waitFor(() => { if (!turn(serverA, "chain-back")) throw new Error("the chain's results have not come back to the Planner"); }, { ...POLL, timeout: 90_000 });
  }, 180_000);

  it("with that Device stopped, lists its bots as offline with when it was last seen and refuses work for them, naming the Device", async () => {
    await serverB.stop();
    await vi.waitFor(async () => {
      const view = (await (await fetch(`${serverA.url}/api/devices`)).json()) as DevicesView;
      if (view.devices.find((device) => device.id === serverB.id)?.online !== false) throw new Error("server-a still lists server-b online");
    }, { timeout: 60_000, interval: 500 });
    script(serverA, planner,
      { key: "list-offline", match: ["Check the team 9a6e"], steps: [{ tool: "list_bots", arguments: {} }], reply: "Listed." },
      { key: "send-offline", match: ["Hand the index over 4f8b"], steps: [{ arguments: { bot_ids: [archivist.id], message: "Rebuild the index 0c5e." }, expectError: true }], reply: "Refused." });
    const [listedText] = replies(await say(serverA, planner, "Check the team 9a6e", "list-offline")).map((one) => one.text);
    expect(listedText).toMatch(new RegExp(`^- Archivist \\[id: ${archivist.id}\\] · server-b · offline \\(last seen \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ, (just now|\\d+ min ago)\\)$`, "m"));

    const [refused] = replies(await say(serverA, planner, "Hand the index over 4f8b", "send-offline"));
    expect(refused).toMatchObject({ error: true, text: expect.stringMatching(recentlyOfflineError("server-b", ". Archivist lives there, so nothing was sent.")) });
  }, 180_000);
});
