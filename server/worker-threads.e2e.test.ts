import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runControlDusk } from "../scripts/control-dusk.ts";
import { OPENED_THREAD_PROMPT } from "./system-prompt.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

type Entry = { key: string; match: string[]; repeat?: boolean; [field: string]: unknown };
type Step = { tool?: string; arguments?: Record<string, unknown>; [field: string]: unknown };
type Turn = { botId: string; threadId?: string; planKey?: string; unplanned?: boolean; system?: string; prompt?: unknown; evidence: Array<{ step?: Step; response?: { result?: { isError?: boolean; content?: Array<{ text: string }> } } }> };
type Line = { id: string; role: string; kind: string; text?: string; steered?: boolean; card?: { subtitle?: string; answered?: string } };

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let scratch: string;
let bot: { id: string; threadId: string };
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
  linked = await launchLinkedServers(["desktop-d", "server-a"], { scripted: true, env: { ...process.env, DUSK_TURN_STALL_MS: "60000" } });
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
  it("starts three workers in one turn, ends it, and replies once when all three results are in", async () => {
    const parts = ["A", "B", "C"];
    script(desktopD, bot.id, parts.map((part) => ({ key: `part-${part}`, match: [`Count folder ${part}.`], gateFile: gate(`part-${part}`), reply: `Folder ${part} has ${part.charCodeAt(0) - 64} files.` })));
    script(desktopD, bot.id, [{ key: "all-in", match: ["#Part A finished", "#Part B finished", "#Part C finished"], reply: "A has 1, B has 2 and C has 3 files." }]);
    const before = (await replies(desktopD, bot.id, bot.threadId)).length;
    const started = await say("BIG JOB", parts.map((part) => start(`Part ${part}`, `Count folder ${part}.`)));
    expect(started.map((one) => one.error)).toEqual([false, false, false]);

    for (const part of parts) {
      open(`part-${part}`);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
    await expect.poll(() => turnsOf(desktopD, "all-in").length, { timeout: 60_000 }).toBe(1);
    await settle(desktopD, bot.id, bot.threadId);
    const said = (await replies(desktopD, bot.id, bot.threadId)).slice(before);
    expect(said).toEqual(["Done BIG JOB.", "A has 1, B has 2 and C has 3 files."]);
    expect(turnsOf(desktopD, "back").filter((turn) => turn.threadId === bot.threadId)).toHaveLength(0);
    expect(turns(desktopD).some((turn) => turn.unplanned)).toBe(false);
  }, 240_000);

  it("lets the held results go as soon as a worker fails, and the last one comes on its own", async () => {
    script(desktopD, bot.id, [
      { key: "fail-A", match: ["Fail part A."], reply: "A is fine." },
      { key: "fail-B", match: ["Fail part B."], delayMs: 1_000, failWith: "Scripted worker failure" },
      { key: "fail-C", match: ["Fail part C."], gateFile: gate("fail-C"), reply: "C is fine." },
      { key: "fail-mixed", match: ["#Fail A finished", "#Fail B failed"], reply: "A is in and B failed; C still runs." },
      { key: "fail-last", match: ["#Fail C finished"], reply: "C is in too." },
    ]);
    await say("FAILING JOB", ["A", "B", "C"].map((part) => start(`Fail ${part}`, `Fail part ${part}.`)));
    await expect.poll(() => turnsOf(desktopD, "fail-mixed").length, { timeout: 60_000 }).toBe(1);
    expect(turnsOf(desktopD, "fail-last")).toHaveLength(0);
    expect(resumes("#Fail A finished")).toHaveLength(1);
    open("fail-C");
    await expect.poll(() => turnsOf(desktopD, "fail-last").length, { timeout: 60_000 }).toBe(1);
    await settle(desktopD, bot.id, bot.threadId);
    expect(resumes("#Fail C finished")).toEqual(turnsOf(desktopD, "fail-last"));
    expect(turns(desktopD).some((turn) => turn.unplanned)).toBe(false);
  }, 240_000);

  it("holds no result past the stall limit for a worker that is stuck", async () => {
    script(desktopD, bot.id, [
      { key: "stuck-quick", match: ["Quick part."], reply: "Quick is done." },
      { key: "stuck-slow", match: ["Slow part."], gateFile: gate("stuck-slow"), reply: "Slow is done." },
      { key: "stuck-quick-in", match: ["#Quick finished"], reply: "Quick is in." },
      { key: "stuck-slow-in", match: ["#Slow "], repeat: true, reply: "Slow is in." },
    ]);
    const [, slow] = await say("STUCK JOB", [start("Quick", "Quick part."), start("Slow", "Slow part.")]);
    const at = Date.now();
    await expect.poll(() => turnsOf(desktopD, "stuck-quick-in").length, { timeout: 120_000, interval: 1_000 }).toBe(1);
    const waited = Date.now() - at;
    expect(waited).toBeGreaterThan(45_000);
    open("stuck-slow");
    await expect.poll(() => busy(desktopD, idOf(slow!.text)), { timeout: 60_000 }).toBe(false);
    await settle(desktopD, bot.id, bot.threadId);
    expect(turns(desktopD).some((turn) => turn.unplanned)).toBe(false);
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
});
