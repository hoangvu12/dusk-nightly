import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runControlDusk } from "../scripts/control-dusk.ts";
import { SEND_ONLY_LINE } from "./send-rules.ts";
import { OPENED_THREAD_PROMPT } from "./system-prompt.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";
import { openSse } from "./testing/sse.ts";

type Entry = { key: string; match: string[]; repeat?: boolean; [field: string]: unknown };
type Step = { tool?: string; arguments?: Record<string, unknown>; [field: string]: unknown };
type Turn = { botId: string; threadId?: string; planKey?: string; unplanned?: boolean; system?: string; prompt?: unknown; evidence: Array<{ step?: Step; response?: { result?: { isError?: boolean; content?: Array<{ text: string }> } } }> };
type Line = { id: string; role: string; kind: string; text?: string; steered?: boolean; card?: { subtitle?: string; answered?: string } };

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let scratch: string;
let bot: { id: string; threadId: string };
const PLAIN = "Plain report: 4 files.";
const scripts = new Map<LinkedServer, Record<string, Entry[]>>();

const gate = (name: string) => join(scratch, name);
const open = (name: string) => writeFileSync(gate(name), "");
const turns = (server: LinkedServer): Turn[] => existsSync(`${server.planPath}.evidence.jsonl`)
  ? readFileSync(`${server.planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Turn) : [];
const turnsOf = (server: LinkedServer, key: string) => turns(server).filter((turn) => turn.planKey === key);
const results = (server: LinkedServer, key: string) => (turnsOf(server, key).at(-1)?.evidence ?? []).filter((entry) => entry.step?.tool)
  .map((entry) => ({ error: entry.response?.result?.isError === true, text: (entry.response?.result?.content ?? []).map((part) => part.text).join("\n") }));
const lines = async (server: LinkedServer, botId: string, threadId: string): Promise<Line[]> =>
  ((await runControlDusk(["messages", "--bot", botId, "--task", threadId, "--limit", "200", "--url", server.url])) as { messages: Line[] }).messages;
const replies = async (server: LinkedServer, botId: string, threadId: string) =>
  (await lines(server, botId, threadId)).filter((line) => line.role === "bot" && line.kind === "text").map((line) => line.text ?? "");
const busy = async (server: LinkedServer, threadId: string) => ((await (await fetch(`${server.url}/api/bots?messages=0`)).json()) as { bots: Array<{ tasks: Array<{ threadId: string; busy?: boolean }> }> })
  .bots.flatMap((one) => one.tasks).find((task) => task.threadId === threadId)?.busy === true;
const idOf = (text: string) => /thread id: ([\w-]+)/.exec(text)![1]!;

function script(server: LinkedServer, botId: string, entries: Entry[]): void {
  const all = scripts.get(server) ?? {};
  all[botId] = [...(all[botId] ?? []).filter((one) => !entries.some((entry) => entry.key === one.key)), ...entries];
  scripts.set(server, all);
  writeFileSync(server.planPath, JSON.stringify(Object.fromEntries(Object.entries(all).map(([id, list]) => [id, { script: list }]))));
}

const settle = (server: LinkedServer, botId: string, threadId: string) =>
  runControlDusk(["wait", "--bot", botId, "--task", threadId, "--timeout", "60", "--url", server.url]);

async function say(key: string, steps: Step[], who = bot): Promise<Array<{ error: boolean; text: string }>> {
  script(desktopD, who.id, [{ key, match: [key], steps, reply: `Done ${key}.` }]);
  await settle(desktopD, who.id, who.threadId);
  await runControlDusk(["send", "--bot", who.id, "--task", who.threadId, "--text", key, "--url", desktopD.url]);
  await expect.poll(() => turnsOf(desktopD, key).length, { timeout: 60_000 }).toBe(1);
  await settle(desktopD, who.id, who.threadId);
  return results(desktopD, key);
}

const start = (title: string, message: string, device?: string): Step => ({ tool: "start_thread", arguments: { title, message, ...(device ? { device } : {}) } });
const message = (threadId: string, text: string): Step => ({ tool: "message_thread", arguments: { thread_id: threadId, message: text } });
const read = (threadId: string, extra: Record<string, unknown> = {}): Step => ({ tool: "read_thread", arguments: { thread_id: threadId, ...extra } });
const stop = (threadId: string): Step => ({ tool: "stop_thread", arguments: { thread_id: threadId } });
const resumes = (prompt: string) => turns(desktopD).filter((turn) => turn.threadId === bot.threadId && JSON.stringify(turn.prompt ?? "").includes(prompt));
const why = (id: string) => `Thread ${id} is not one of yours: message_thread, read_thread and stop_thread reach only the threads you started with start_thread and the threads those started.`;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "dusk-worker-threads-"));
  linked = await launchLinkedServers(["desktop-d", "server-a"], { scripted: true, env: { ...process.env, FAKE_CLAUDE_PLAIN_TEXT: PLAIN } });
  [desktopD, serverA] = linked.servers as [LinkedServer, LinkedServer];
  const first = ((await (await fetch(`${desktopD.url}/api/bots?messages=0`)).json()) as { bots: Array<{ id: string; threadId: string }> }).bots[0]!;
  bot = { id: first.id, threadId: first.threadId };
  for (const server of [desktopD, serverA]) script(server, bot.id, [{ key: "back", match: ["finished [thread id:"], repeat: true, reply: "Noted a result." }]);
}, 180_000);

afterAll(async () => {
  await linked?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}, 60_000);

describe("a bot orchestrates its workers", () => {
  it("hands each worker's result back as it finishes, and two that finish together wake the bot once", async () => {
    script(desktopD, bot.id, [
      { key: "solo-a", match: ["Solo part A."], gateFile: gate("solo-a"), reply: "Solo A is done." },
      { key: "pair-b", match: ["Pair part B."], gateFile: gate("pair"), reply: "Pair B is done." },
      { key: "pair-c", match: ["Pair part C."], gateFile: gate("pair"), delayMs: 600, reply: "Pair C is done." },
      { key: "solo-in", match: ["#Solo A finished"], reply: "A is in." },
      { key: "pair-in", match: ["#Pair B finished", "#Pair C finished"], reply: "B and C are in." },
    ]);
    await say("SPREAD JOB", [start("Solo A", "Solo part A."), start("Pair B", "Pair part B."), start("Pair C", "Pair part C.")]);

    open("solo-a");
    await expect.poll(() => turnsOf(desktopD, "solo-in").length, { timeout: 20_000 }).toBe(1);
    await settle(desktopD, bot.id, bot.threadId);

    open("pair");
    await expect.poll(() => turnsOf(desktopD, "pair-in").length, { timeout: 60_000 }).toBe(1);
    await settle(desktopD, bot.id, bot.threadId);
    expect(resumes("#Pair B finished")).toEqual(turnsOf(desktopD, "pair-in"));
    expect(resumes("#Pair C finished")).toEqual(turnsOf(desktopD, "pair-in"));
    expect(turns(desktopD).some((turn) => turn.unplanned)).toBe(false);
  }, 240_000);

  it("hands a worker's result back once, and a later turn of it only with what that turn added", async () => {
    const carryOn = "you ended by naming a next step";
    script(desktopD, bot.id, [
      { key: "report", match: ["Write the report."], streamTools: true, steps: [{ tool: "list_threads", arguments: {} }], reply: "Report: 3 files. Shall I continue?" },
      { key: "report-more", match: [carryOn], streamTools: true, steps: [{ tool: "list_threads", arguments: {} }], reply: "Also found 2 more. Shall I continue?" },
      { key: "report-nothing", match: [carryOn], streamTools: true, steps: [{ tool: "list_threads", arguments: {} }], reply: "" },
    ]);
    const [opened] = await say("REPORT JOB", [start("Report job", "Write the report.")]);
    const worker = idOf(opened!.text);
    await expect.poll(() => turnsOf(desktopD, "report-nothing").length, { timeout: 60_000 }).toBe(1);
    await settle(desktopD, bot.id, worker);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await settle(desktopD, bot.id, bot.threadId);

    const handed = (await lines(desktopD, bot.id, bot.threadId)).filter((line) => line.role === "user" && line.text?.startsWith("#Report job ")).map((line) => line.text);
    expect(handed).toEqual([
      `#Report job finished [thread id: ${worker}]:\n\nReport: 3 files. Shall I continue?`,
      `#Report job finished [thread id: ${worker}]:\n\nAlso found 2 more. Shall I continue?`,
    ]);
    expect(turns(desktopD).some((turn) => turn.unplanned)).toBe(false);
  }, 240_000);

  it("holds a worker's result while a thread it started still runs, and hands back only its final reply", async () => {
    script(desktopD, bot.id, [
      { key: "nest-top", match: ["Run the nested job."], steps: [start("Nested part", "Do the nested part.")], reply: "Started the nested part." },
      { key: "nest-part", match: ["Do the nested part."], gateFile: gate("nest"), reply: "Nested part done." },
      { key: "nest-back", match: ["#Nested part finished"], reply: "Nested job done: the part is in." },
    ]);
    const [opened] = await say("NEST JOB", [start("Nested job", "Run the nested job.")]);
    const worker = idOf(opened!.text);
    await expect.poll(() => turnsOf(desktopD, "nest-top").length, { timeout: 60_000 }).toBe(1);
    await expect.poll(() => busy(desktopD, worker), { timeout: 30_000 }).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    const nested = async () => (await lines(desktopD, bot.id, bot.threadId)).filter((line) => line.role === "user" && line.text?.startsWith("#Nested job ")).map((line) => line.text);
    expect(await nested()).toEqual([]);

    open("nest");
    await expect.poll(nested, { timeout: 60_000 }).toEqual([`#Nested job finished [thread id: ${worker}]:\n\nNested job done: the part is in.`]);
    await settle(desktopD, bot.id, worker);
    await settle(desktopD, bot.id, bot.threadId);
    expect(await nested()).toHaveLength(1);
    expect(turns(desktopD).some((turn) => turn.unplanned)).toBe(false);
  }, 240_000);

  it("hands back a worker's plain final reply, with no send-only rule there and no resume after it", async () => {
    script(desktopD, bot.id, [{ key: "plain", match: ["Report in plain words."], reply: PLAIN }]);
    const [opened] = await say("PLAIN JOB", [start("Plain job", "Report in plain words.")]);
    const worker = idOf(opened!.text);
    await expect.poll(async () => (await lines(desktopD, bot.id, bot.threadId)).some((line) => line.role === "user" && line.text === `#Plain job finished [thread id: ${worker}]:\n\n${PLAIN}`), { timeout: 60_000 }).toBe(true);
    await settle(desktopD, bot.id, worker);
    await settle(desktopD, bot.id, bot.threadId);
    expect(turnsOf(desktopD, "plain").at(-1)?.system).not.toContain(SEND_ONLY_LINE);
    expect(turnsOf(desktopD, "PLAIN JOB").at(-1)?.system).toContain(SEND_ONLY_LINE);
    expect(turns(desktopD).filter((turn) => turn.threadId === worker).map((turn) => turn.planKey)).toEqual(["plain"]);
    expect(turns(desktopD).some((turn) => turn.unplanned)).toBe(false);
  }, 240_000);

  it("sends no done while a thread the chat started runs, and one once its result is in", async () => {
    script(desktopD, bot.id, [{ key: "held", match: ["Finish the held part."], gateFile: gate("held"), reply: "Held part done." }]);
    const stream = await openSse(`${desktopD.url}/api/events`);
    const dones = () => stream.frames.filter((frame) => frame.kind === "notify" && frame.notification?.kind === "done" && frame.notification.threadId === bot.threadId);
    try {
      await say("HELD JOB", [start("Held part", "Finish the held part.")]);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect(dones()).toEqual([]);

      open("held");
      await expect.poll(() => resumes("#Held part finished").length, { timeout: 60_000 }).toBe(1);
      await settle(desktopD, bot.id, bot.threadId);
      await expect.poll(() => dones().length, { timeout: 20_000 }).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect(dones()).toHaveLength(1);
    } finally {
      stream.close();
    }
  }, 240_000);

  describe.each([
    { tag: "local", server: () => desktopD, device: undefined, name: "desktop-d" },
    { tag: "remote", server: () => serverA, device: "server-a", name: "server-a" },
  ])("a $tag worker", ({ tag, server, device, name }) => {
    let worker: string;
    const workerSays = (entries: Entry[]) => script(server(), bot.id, entries.map((entry) => ({ ...entry, key: `${tag}-${entry.key}` })));
    const quiet = async () => {
      await settle(server(), bot.id, worker);
      await settle(desktopD, bot.id, bot.threadId);
    };

    it("starts with word that its final reply is its result, and a message to it while it is idle starts its next turn with that text", async () => {
      workerSays([
        { key: "first", match: [`Get ready ${tag}.`], reply: "Ready." },
        { key: "count", match: [`Count to three ${tag}.`], reply: "1 2 3" },
      ]);
      const [opened] = await say(`OPEN ${tag}`, [start(`Helper ${tag}`, `Get ready ${tag}.`, device)]);
      worker = idOf(opened!.text);
      await expect.poll(() => replies(server(), bot.id, worker), { timeout: 60_000 }).toContain("Ready.");
      expect(turnsOf(server(), `${tag}-first`).at(-1)?.system).toContain(OPENED_THREAD_PROMPT.trim());
      expect(turnsOf(desktopD, `OPEN ${tag}`).at(-1)?.system).not.toContain(OPENED_THREAD_PROMPT.trim());
      await quiet();

      const [sent] = await say(`IDLE ${tag}`, [message(worker, `Count to three ${tag}.`)]);
      expect(sent).toEqual({ error: false, text: `Sent to #Helper ${tag} on ${name}. It was not running, so this starts a new turn there.` });
      await expect.poll(() => replies(server(), bot.id, worker), { timeout: 60_000 }).toContain("1 2 3");
      expect(turnsOf(server(), `${tag}-count`).at(-1)?.threadId).toBe(worker);
    }, 240_000);

    it("reaches a running turn at its next step", async () => {
      workerSays([{ key: "hold", match: [`Hold on ${tag}.`], gateFile: gate(`hold-${tag}`), echoSteered: true, reply: "Held" }]);
      await quiet();
      await say(`HOLD ${tag}`, [message(worker, `Hold on ${tag}.`)]);
      await expect.poll(() => busy(server(), worker), { timeout: 30_000 }).toBe(true);

      const [sent] = await say(`STEER ${tag}`, [message(worker, "Also say purple.")]);
      expect(sent).toEqual({ error: false, text: `Sent to #Helper ${tag} on ${name}. It is running, so it reads this at its next step.` });
      expect((await lines(server(), bot.id, worker)).find((line) => line.role === "user" && line.text?.endsWith("Also say purple."))?.steered).toBe(true);
      open(`hold-${tag}`);
      await expect.poll(async () => (await replies(server(), bot.id, worker)).find((text) => text.startsWith("Held")), { timeout: 60_000 }).toContain("Also say purple.");
    }, 240_000);

    it("answers the question the worker waits on", async () => {
      workerSays([{ key: "ask", match: [`Ask me ${tag}.`], timeoutMs: 120_000,
        steps: [{ server: "dusk", tool: "ask_user", arguments: { question: "Which colour?", choices: ["Red", "Blue"] }, capture: { answer: "([\\s\\S]+)" } }], reply: "Picked {{answer}}" }]);
      await quiet();
      await say(`ASK ${tag}`, [message(worker, `Ask me ${tag}.`)]);
      await expect.poll(async () => (await lines(server(), bot.id, worker)).some((line) => line.kind === "options" && line.card?.subtitle === "Which colour?" && !line.card.answered), { timeout: 60_000 }).toBe(true);

      const [answered] = await say(`ANSWER ${tag}`, [message(worker, "Blue")]);
      expect(answered).toEqual({ error: false, text: `Answered the question #Helper ${tag} on ${name} waited on ("Which colour?"). It carries on with your answer.` });
      await expect.poll(async () => (await replies(server(), bot.id, worker)).find((text) => text.startsWith("Picked")), { timeout: 60_000 }).toContain("Blue");
      expect((await lines(server(), bot.id, worker)).find((line) => line.kind === "options")?.card).toMatchObject({ answered: "answer" });
    }, 240_000);

    it("reads the worker's messages and tool steps, and pages a long one", async () => {
      const bubbles = Array.from({ length: 5 }, (_, index) => `${"word ".repeat(1_500)}part ${index + 1}`);
      workerSays([{ key: "long", match: [`Write it all ${tag}.`], streamTools: true,
        steps: [{ tool: "list_threads", arguments: {} }, ...bubbles.map((text) => ({ tool: "send_message", arguments: { text, end_turn: false } }))], reply: "All written." }]);
      await quiet();
      await say(`LONG ${tag}`, [message(worker, `Write it all ${tag}.`)]);
      await expect.poll(async () => (await replies(server(), bot.id, worker)).some((text) => text.startsWith("word word")), { timeout: 60_000 }).toBe(true);
      await quiet();

      const [first, second] = await say(`READ ${tag}`, [read(worker), read(worker, { offset: 16_000 })]);
      expect(first!.error).toBe(false);
      expect(first!.text.startsWith(`#Helper ${tag} on ${name} [thread id: ${worker}], not running.\n`)).toBe(true);
      expect(first!.text).toContain(`Get ready ${tag}.`);
      expect(first!.text).toContain("] reply: Ready.");
      expect(first!.text).toMatch(/\] step: [^\n]*list_threads/);
      expect(first!.text).toMatch(/Characters 0-16000 of \d+\. Next page: read_thread with offset 16000\.$/);
      expect(second!.text).toMatch(/Characters 16000-32000 of \d+\. Next page: read_thread with offset 32000\.$/);
      expect(second!.text).toContain("part 3");

      const last = (await lines(server(), bot.id, worker)).at(-1)!.id;
      const [later] = await say(`SINCE ${tag}`, [read(worker, { since: last })]);
      expect(later!.text).toBe(`#Helper ${tag} on ${name} [thread id: ${worker}], not running.\nNothing new.\nPass since "${last}" to read only what comes after this.`);
    }, 240_000);

    it("stops a running turn, and a later message starts it again", async () => {
      workerSays([
        { key: "stuck", match: [`Wait forever ${tag}.`], gateFile: gate(`never-${tag}`), reply: "Never." },
        { key: "again", match: [`Start again ${tag}.`], reply: "Back." },
      ]);
      await quiet();
      await say(`STUCK ${tag}`, [message(worker, `Wait forever ${tag}.`)]);
      await expect.poll(() => busy(server(), worker), { timeout: 30_000 }).toBe(true);

      const [stopped] = await say(`STOP ${tag}`, [stop(worker)]);
      expect(stopped).toEqual({ error: false, text: `Stopped the running turn of #Helper ${tag} on ${name}. The thread stays: message_thread starts it again.` });
      await expect.poll(() => busy(server(), worker), { timeout: 30_000 }).toBe(false);
      expect(await replies(server(), bot.id, worker)).not.toContain("Never.");

      const [sent] = await say(`AGAIN ${tag}`, [message(worker, `Start again ${tag}.`)]);
      expect(sent!.text).toBe(`Sent to #Helper ${tag} on ${name}. It was not running, so this starts a new turn there.`);
      await expect.poll(() => replies(server(), bot.id, worker), { timeout: 60_000 }).toContain("Back.");
    }, 240_000);
  });

  it("refuses to message, read or stop a thread the bot didn't start, or another bot's, and says so", async () => {
    const { bot: made } = (await runControlDusk(["new-bot", "--name", "Other", "--url", desktopD.url])) as { bot: { id: string; activeTaskId: string } };
    const other = { id: made.id, threadId: made.activeTaskId };
    for (const server of [desktopD, serverA]) {
      script(server, other.id, [{ key: "theirs", match: ["Their own work."], repeat: true, reply: "Theirs." }, { key: "other-back", match: ["finished [thread id:"], repeat: true, reply: "Fine." }]);
    }
    const [here, there] = await say("OTHER STARTS", [start("Theirs here", "Their own work."), start("Theirs there", "Their own work.", "server-a")], other);
    const targets = [idOf(here!.text), idOf(there!.text), other.threadId];
    await expect.poll(async () => (await lines(desktopD, other.id, other.threadId)).filter((line) => line.role === "user" && line.text?.includes("finished [thread id:")).length, { timeout: 60_000 }).toBe(2);
    await settle(desktopD, other.id, other.threadId);

    const refused = await say("TRESPASS", targets.flatMap((id) => [message(id, "Hi."), read(id), stop(id)]).map((step) => ({ ...step, expectError: true })));
    expect(refused).toEqual(targets.flatMap((id) => [
      { error: true, text: `Couldn't send that message: Thread ${id} is not one of yours: message_thread reaches only the threads you started with start_thread and the threads those started, and from a thread started on another device, the thread that started it and its siblings.` },
      { error: true, text: `Couldn't read that thread: ${why(id)}` },
      { error: true, text: `Couldn't stop that thread: ${why(id)}` },
    ]));
    expect((await lines(desktopD, other.id, targets[0]!)).filter((line) => line.text?.endsWith("Hi."))).toEqual([]);
    expect((await lines(serverA, other.id, targets[1]!)).filter((line) => line.text?.endsWith("Hi."))).toEqual([]);
  }, 240_000);

  it("stops the threads a worker on another device started there when the chat stops all its work", async () => {
    const { bot: made } = (await runControlDusk(["new-bot", "--name", "Fleet", "--url", desktopD.url])) as { bot: { id: string; activeTaskId: string } };
    const fleet = { id: made.id, threadId: made.activeTaskId };
    script(desktopD, fleet.id, [{ key: "fleet-back", match: ["finished [thread id:"], repeat: true, reply: "Noted." }]);
    script(serverA, fleet.id, [
      { key: "far-top", match: ["Run the far job."], steps: [start("Far part", "Do the far part.")], reply: "Started the far part." },
      { key: "far-part", match: ["Do the far part."], readyFile: gate("far-part-ready"), gateFile: gate("never"), reply: "Far part done." },
    ]);
    await say("FAR JOB", [start("Far job", "Run the far job.", "server-a")], fleet);
    await expect.poll(() => existsSync(gate("far-part-ready")), { timeout: 60_000 }).toBe(true);

    const [stopped] = await say("FAR STOP", [{ tool: "stop_thread", arguments: { all: true } }], fleet);
    expect(stopped!.text).toMatch(/^Stopped: [^\n]*#Far part on server-a/);
    expect(stopped!.text).not.toContain("Couldn't confirm");
  }, 240_000);
});
