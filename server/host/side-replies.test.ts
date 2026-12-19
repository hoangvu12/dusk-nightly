import { describe, expect, it, vi } from "vitest";

import type { RuntimeEvent, SteerOutcome } from "../contracts.ts";
import type { Checklist } from "../batch-checklist.ts";
import { toolStep } from "../step-summary.ts";
import { sideReplyText } from "../side-reply-prompt.ts";
import type { SideRunning } from "../side-reply-prompt.ts";
import { createSideReplies, recentLines, repliesWhileWorking, runningAsk, type SideRequest, type SideRow, type SideSendFacts, type SideWriter } from "./side-replies.ts";

const THREAD = "th1";
const TURN = "turn-1";
const BOT = "bot1";

function event(fields: Record<string, unknown>): RuntimeEvent {
  return { eventId: `e${Math.random()}`, provider: "claudeAgent", threadId: THREAD, turnId: TURN, createdAt: new Date().toISOString(), ...fields } as RuntimeEvent;
}
const toolStart = (title: string, input: unknown, id = title) =>
  event({ type: "item.started", itemType: "tool", itemId: id, title, input: JSON.stringify(input), step: toolStep({ title, input: JSON.stringify(input) }) });

const said = (text: string) => event({ type: "item.completed", itemType: "assistant_text", itemId: `t${Math.random()}`, text });

function setup(options: { reply?: string | ((options: Parameters<SideWriter>[1]) => Promise<string>); steers?: boolean; steerOutcome?: SteerOutcome; writer?: boolean; checklist?: Checklist | null; threads?: SideRunning[]; timeoutMs?: number; pauses?: boolean; fresh?: boolean; now?: () => number; folder?: string; fileLookMs?: number } = {}) {
  const turn = { running: true, steered: [] as string[], queued: [] as string[], paused: [] as string[] };
  const posts: string[] = [];
  const prompts: string[] = [];
  const rows: SideRow[] = [
    { id: "m1", role: "user", kind: "text", text: "find me the three cheapest flights to Goa next week" },
    { id: "m2", role: "bot", kind: "text", text: "On it, comparing fares now." },
  ];
  const writer: SideWriter = vi.fn(async (prompt: string, writing: Parameters<SideWriter>[1]) => {
    prompts.push(prompt);
    const reply = options.reply ?? "Yes, I'm doing this myself. I'm comparing fares right now.";
    return typeof reply === "string" ? reply : reply(writing);
  });
  const replies = createSideReplies<SideRequest>({
    writer: () => (options.writer === false ? null : { write: writer, ...(options.folder ? { folder: options.folder } : {}) }),
    bot: () => ({ name: "Pepper", soul: "A travel helper." }),
    transcript: () => rows,
    checklist: () => options.checklist ?? null,
    threads: () => options.threads ?? [],
    busy: () => turn.running,
    canSteer: () => turn.running && options.steers !== false,
    steer: async (_request, prompt) => {
      const outcome = options.steerOutcome ?? "steered";
      if (outcome !== "refused") turn.steered.push(prompt);
      return outcome;
    },
    queueNext: (_request, prompt) => { turn.queued.push(prompt); },
    post: (_threadId, text) => { posts.push(text); },
    ...(options.pauses ? { pause: async (_request: SideRequest, prompt: string) => { turn.paused.push(prompt); turn.running = false; } } : {}),
    timeoutMs: options.timeoutMs,
    fileLookMs: options.fileLookMs,
    ...(options.now ? { now: options.now } : {}),
  });
  // a turn that has already said something, unless the test is about one that just started
  if (!options.fresh) {
    replies.onEvent(event({ type: "turn.started" }));
    replies.onEvent(said("On it, comparing fares now."));
  }
  let n = 0;
  const send = (text: string) => {
    const id = `p${++n}`;
    rows.push({ id, role: "user", kind: "text", text, steered: true });
    return replies.handle({ botId: BOT, threadId: THREAD, messageId: id, text, prompt: `Person: ${text}` });
  };
  return { replies, turn, posts, prompts, send, writer, rows };
}

describe("the side responder's prompt and reply", () => {
  it("posts the model's words as they are, and nothing empty, fenced or overlong", () => {
    expect(sideReplyText("  Yes, myself.\n")).toBe("Yes, myself.");
    expect(sideReplyText("   ")).toBeNull();
    expect(sideReplyText("```\nYes\n```")).toBeNull();
    expect(sideReplyText("x".repeat(2_000))).toBeNull();
  });

  it("gives the responder the task, where it stands, the conversation and the new message", async () => {
    const { replies, prompts, send } = setup({ checklist: { title: "Fares", verb: "check", items: [{ text: "IndiGo", state: "done" }, { text: "Air India", state: "open" }, { text: "Vistara", state: "open" }] } });
    replies.onEvent(event({ type: "turn.started" }));
    replies.onEvent(toolStart("WebSearch", { query: "Delhi to Goa flights next week" }));
    replies.onEvent(event({ type: "turn.progress", activity: "tool", tool: "set_status", label: "Comparing Goa fares" }));
    await send("are you doing this yourself?");
    const prompt = prompts[0]!;
    expect(prompt).toContain("find me the three cheapest flights to Goa next week");
    expect(prompt).toContain("- Doing now: Comparing Goa fares");
    expect(prompt).toMatch(/Done so far[^\n]*\n- [^\n]*Goa flights/);
    expect(prompt).toContain('Checklist "Fares": 1 of 3 done, next: Air India.');
    expect(prompt).toContain("Pepper: On it, comparing fares now.");
    expect(prompt).toContain("<<<\nare you doing this yourself?\n>>>");
    expect(prompt).toContain("their new message reaches it at its next step");
    expect(prompt).not.toContain("Person: are you doing this yourself?");
  });

  it("shows each step still running and for how long, and the work running alongside it", async () => {
    let clock = 0;
    const { replies, prompts, send } = setup({ now: () => clock, threads: [{ label: "Hotels in Panjim", ms: 4 * 60_000 }] });
    replies.onEvent(toolStart("Bash", { command: "pnpm test" }, "tests"));
    replies.onEvent(event({ type: "subagent.started", subagentId: "sub-1", title: "Research prices" }));
    replies.onEvent({ ...toolStart("Bash", { command: "curl -s https://example.test/prices" }, "sub-fetch"), subagentId: "sub-1" } as RuntimeEvent);
    clock = 47_000;
    await send("how's it going?");
    expect(prompts[0]).toMatch(/\n- Running: [^\n]+, for 47 s\n/);
    expect(prompts[0]!.match(/\n- Running: /g)).toHaveLength(1);
    expect(prompts[0]).toContain("\n- Also running alongside: Research prices, for 47 s\n");
    expect(prompts[0]).toContain("\n- Also running alongside: Hotels in Panjim, for 4 min\n");

    replies.onEvent(event({ type: "item.completed", itemType: "tool", itemId: "tests", ok: true }));
    replies.onEvent(event({ type: "subagent.completed", subagentId: "sub-1", ok: true }));
    await send("and now?");
    expect(prompts[1]).not.toContain("- Running: ");
    expect(prompts[1]).not.toContain("Research prices");
  });

  it("reports the running turn's newest step and when it began, and nothing once the turn ends", () => {
    let clock = 1_000;
    const { replies } = setup({ now: () => clock });
    replies.onEvent(toolStart("WebSearch", { query: "Delhi to Goa flights next week" }, "tool-1"));
    expect(replies.latestStep(THREAD)).toEqual({ step: expect.stringContaining("Goa flights"), at: 1_000 });
    clock = 5_000;
    replies.onEvent(toolStart("WebSearch", { query: "Mumbai to Goa trains" }, "tool-2"));
    expect(replies.latestStep(THREAD)).toEqual({ step: expect.stringContaining("Goa trains"), at: 5_000 });
    replies.onEvent(event({ type: "turn.completed" }));
    expect(replies.latestStep(THREAD)).toBeUndefined();
  });

  it("tells the responder how long ago the work was last heard from", async () => {
    let clock = 0;
    const { replies, prompts, send } = setup({ now: () => clock });
    replies.onEvent(toolStart("WebSearch", { query: "Delhi to Goa flights next week" }, "tool-1"));
    clock += 20 * 60_000;
    await send("are you stuck?");
    replies.onEvent(event({ type: "item.completed", itemType: "tool", itemId: "tool-1", ok: true }));
    await send("and now?");
    expect(prompts[0]).toContain("- Last heard from the work: 20 min ago\n");
    expect(prompts[1]).toContain("- Last heard from the work: just now\n");
  });

  it("tells the responder the message waits for the task to end when the engine cannot take it now", async () => {
    const { prompts, send } = setup({ steers: false });
    await send("only direct flights");
    expect(prompts[0]).toContain("their new message reaches it once the task in progress is done");
    expect(prompts[0]).not.toContain("at its next step");
  });

  it("reads the running ask and the recent lines around the new message", () => {
    const rows: SideRow[] = [
      { id: "a", role: "user", kind: "text", text: "first ask" },
      { id: "b", role: "bot", kind: "activity" },
      { id: "c", role: "user", kind: "text", text: "earlier aside", steered: true },
      { id: "d", role: "user", kind: "text", text: "new", steered: true },
    ];
    expect(runningAsk(rows, "d")).toBe("first ask");
    expect(recentLines(rows, "d")).toEqual([{ who: "person", text: "first ask" }, { who: "person", text: "earlier aside" }]);
  });
});

describe("side reply routing", () => {
  it("posts the reply, then passes the message into the running turn with the reply marked as already said", async () => {
    const { turn, posts, send } = setup({ reply: "Sure, right after the fares." });
    expect(await send("also find me a hotel in Panjim")).toBe("steered");
    expect(posts).toEqual(["Sure, right after the fares."]);
    expect(turn).toMatchObject({ running: true, queued: [], paused: [] });
    expect(turn.steered).toHaveLength(1);
    expect(turn.steered[0]).toContain("Person: also find me a hotel in Panjim");
    expect(turn.steered[0]).toContain('you already replied in the chat: "Sure, right after the fares."');
    expect(turn.steered[0]).toContain("never acknowledge, repeat or answer it again");
    expect(turn.steered[0]).toContain("say only what is new");
  });

  it("passes a question in too, so the turn knows what was asked even when it needs nothing", async () => {
    const { turn, posts, send } = setup();
    expect(await send("are you doing this yourself?")).toBe("steered");
    expect(posts).toEqual(["Yes, I'm doing this myself. I'm comparing fares right now."]);
    expect(turn.steered[0]).toContain("Person: are you doing this yourself?");
    expect(turn.steered[0]).toContain("if not, carry on");
    expect(turn.running).toBe(true);
  });

  it("queues the message first for the next turn when the engine cannot take it mid-turn, and never pauses the turn", async () => {
    const { turn, posts, send } = setup({ steers: false, pauses: true, reply: "Got it, direct flights only, once this search is done." });
    expect(await send("only direct flights please")).toBe("queued");
    expect(turn).toMatchObject({ running: true, steered: [], paused: [] });
    expect(turn.queued).toHaveLength(1);
    expect(turn.queued[0]).toContain("Person: only direct flights please");
    expect(turn.queued[0]).toContain('you already replied in the chat: "Got it, direct flights only, once this search is done."');
    expect(turn.queued[0]).toContain("If it needs nothing more, send nothing.");
    expect(posts).toEqual(["Got it, direct flights only, once this search is done."]);
  });

  it("queues a message the ending turn refused", async () => {
    const { turn, send } = setup({ steerOutcome: "refused", reply: "Got it." });
    expect(await send("only direct flights")).toBe("queued");
    expect(turn.queued).toHaveLength(1);
  });

  it("drops a reply that is ready only after the turn ended, and queues the message for the next turn to answer", async () => {
    let finish!: (value: string) => void;
    const { turn, send, posts } = setup({ reply: () => new Promise((resolve) => { finish = resolve; }) });
    const pending = send("only direct flights");
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    turn.running = false;
    finish("Got it.");
    expect(await pending).toBe("dropped");
    expect(posts).toEqual([]);
    expect(turn.steered).toEqual([]);
    expect(turn.queued).toEqual(["Person: only direct flights"]);
  });

  it("never stops the turn itself: a message asking to drop the work only gets a reply and reaches the turn", async () => {
    const { turn, posts, send } = setup({ reply: "Okay, I'll leave it there." });
    expect(await send("actually forget it, don't bother")).toBe("steered");
    expect(turn.running).toBe(true);
    expect(turn.steered[0]).toContain("Person: actually forget it, don't bother");
    expect(posts).toEqual(["Okay, I'll leave it there."]);
  });

  it("folds a burst into the turn it just started: no quick reply and no responder call, one answer for both", async () => {
    const { turn, posts, send, writer } = setup({ fresh: true });
    expect(await send("find me cheap flights to Goa")).toBe("folded");
    expect(writer).not.toHaveBeenCalled();
    expect(posts).toEqual([]);
    expect(turn.steered).toHaveLength(1);
    expect(turn.steered[0]).toContain("Person: find me cheap flights to Goa");
    expect(turn.steered[0]).toContain("right after their message before it, \"find me the three cheapest flights to Goa next week\"");
    expect(turn.steered[0]).toContain("answer them together, once");
  });

  it("folds a burst sent before the engine has started the turn into that turn once it starts, not into a second turn", async () => {
    const options: { fresh: boolean; steerOutcome: SteerOutcome } = { fresh: true, steerOutcome: "refused" };
    const { replies, turn, send } = setup(options);
    const sent = send("find me cheap flights to Goa");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(turn.steered).toEqual([]);
    options.steerOutcome = "steered";
    replies.onEvent(event({ type: "turn.started" }));
    expect(await sent).toBe("folded");
    expect(turn.steered).toHaveLength(1);
    expect(turn.steered[0]).toContain("answer them together, once");
    expect(turn.queued).toEqual([]);
  });

  it("folds a burst on an engine that cannot steer by pausing the silent turn and running both together", async () => {
    const { turn, posts, send } = setup({ fresh: true, steers: false, pauses: true });
    expect(await send("find me cheap flights to Goa")).toBe("folded");
    expect(posts).toEqual([]);
    expect(turn.paused).toHaveLength(1);
    expect(turn.paused[0]).toContain("answer them together, once");
  });

  it("does not fold into a turn that has worked a while, even a silent one", async () => {
    let at = 1_000_000;
    const { replies, send, writer } = setup({ fresh: true, now: () => at });
    replies.onEvent(event({ type: "turn.started" }));
    at += 31_000;
    expect(await send("are you doing this yourself?")).toBe("steered");
    expect(writer).toHaveBeenCalledTimes(1);
  });

  it("does not fold into a turn that has started a step", async () => {
    const { replies, send } = setup({ fresh: true });
    replies.onEvent(event({ type: "turn.started" }));
    replies.onEvent(toolStart("WebSearch", { query: "Goa flights" }));
    expect(await send("are you doing this yourself?")).toBe("steered");
  });

  it("steers the message in with a note to keep the earlier ask going when the responder fails, times out or writes nothing usable", async () => {
    const failing = setup({ reply: () => Promise.reject(new Error("boom")) });
    expect(await failing.send("who are their two closest competitors?")).toBe("fallback");
    expect(failing.turn.steered).toHaveLength(1);
    expect(failing.turn.steered[0]).toContain("Person: who are their two closest competitors?");
    expect(failing.turn.steered[0]).toContain("Keep the earlier task going unless they say to stop or drop it");
    expect(failing.turn.queued).toEqual([]);
    expect(failing.posts).toEqual([]);

    const slow = setup({ reply: () => new Promise(() => {}), timeoutMs: 20 });
    expect(await slow.send("hi?")).toBe("fallback");
    expect(slow.turn.steered[0]).toContain("Keep the earlier task going");
    expect(slow.posts).toEqual([]);

    const unusable = setup({ reply: "   " });
    expect(await unusable.send("hi?")).toBe("fallback");
    expect(unusable.turn).toMatchObject({ running: true, queued: [] });
    expect(unusable.turn.steered[0]).toContain("Keep the earlier task going");
  });

  it("lets the responder read the working folder where its engine can, and never elsewhere", async () => {
    const reads = setup({ folder: "/work/site", reply: async (writing) => (writing.readFiles ? "No, the nav stays the same." : "I'll check.") });
    expect(await reads.send("does this change the nav?")).toBe("steered");
    expect(reads.writer).toHaveBeenCalledTimes(1);
    expect(reads.writer).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ readFiles: { folder: "/work/site", rounds: 3 } }));
    expect(reads.prompts[0]).toContain("you may read and search the working folder");
    expect(reads.posts).toEqual(["No, the nav stays the same."]);

    const cannot = setup({ reply: async (writing) => (writing.readFiles ? "No, the nav stays the same." : "I'll check.") });
    await cannot.send("does this change the nav?");
    expect(cannot.writer).toHaveBeenCalledWith(expect.any(String), expect.not.objectContaining({ readFiles: expect.anything() }));
    expect(cannot.prompts[0]).not.toContain("working folder");
    expect(cannot.posts).toEqual(["I'll check."]);
  });

  it("writes the reply without the folder when a look in it runs over its time or rounds", async () => {
    const answer = async (writing: Parameters<SideWriter>[1], look: () => Promise<string>) => {
      if (writing.readFiles) return look();
      await new Promise((resolve) => setTimeout(resolve, 50));
      return "Not sure yet, I'll check after the tests.";
    };
    const slow = setup({ folder: "/work/site", timeoutMs: 300, fileLookMs: 20, reply: (writing) => answer(writing, () => new Promise(() => {})) });
    expect(await slow.send("does this change the nav?")).toBe("steered");
    expect(slow.posts).toEqual(["Not sure yet, I'll check after the tests."]);
    expect(slow.prompts[1]).not.toContain("working folder");

    const overRounds = setup({ folder: "/work/site", reply: (writing) => answer(writing, () => Promise.reject(new Error("Reached maximum number of turns (4)"))) });
    expect(await overRounds.send("does this change the nav?")).toBe("steered");
    expect(overRounds.posts).toEqual(["Not sure yet, I'll check after the tests."]);
  });

  it("queues the message as the person's next line when no quick reply comes and the turn cannot take it", async () => {
    const cannot = setup({ reply: () => Promise.reject(new Error("boom")), steers: false });
    expect(await cannot.send("hi?")).toBe("fallback");
    expect(cannot.turn.queued).toEqual(["Person: hi?"]);
    expect(cannot.turn.steered).toEqual([]);

    const refused = setup({ reply: () => Promise.reject(new Error("boom")), steerOutcome: "refused" });
    expect(await refused.send("hi?")).toBe("fallback");
    expect(refused.turn.queued).toEqual(["Person: hi?"]);
  });

  it("steers the message in with the same note when nobody can write a quick reply", async () => {
    const { replies, send, writer, turn } = setup({ writer: false });
    expect(replies.available(BOT, THREAD)).toBe(false);
    expect(await send("hi?")).toBe("fallback");
    expect(turn.steered[0]).toContain("it has had no reply yet");
    expect(turn.queued).toEqual([]);
    expect(writer).not.toHaveBeenCalled();
  });

  it("handles a thread's messages in the order they came", async () => {
    const order: string[] = [];
    let first = true;
    const { send, posts } = setup({
      reply: async () => {
        if (first) { first = false; await new Promise((resolve) => setTimeout(resolve, 30)); order.push("first"); return "Still on it."; }
        order.push("second");
        return "Sure, right after.";
      },
    });
    await Promise.all([send("how is it going?"), send("and the hotels too")]);
    expect(order).toEqual(["first", "second"]);
    expect(posts).toEqual(["Still on it.", "Sure, right after."]);
  });

  it("writes one reply per message, and nothing more when the main turn finishes", async () => {
    const { replies, posts, send, turn } = setup();
    replies.onEvent(event({ type: "turn.started" }));
    replies.onEvent(said("On it."));
    await send("are you doing this yourself?");
    replies.onEvent(event({ type: "item.completed", itemType: "assistant_text", text: "Here are the three cheapest flights." }));
    replies.onEvent(event({ type: "turn.completed", ok: true }));
    turn.running = false;
    await Promise.resolve();
    expect(posts).toHaveLength(1);
    expect(turn.steered).toHaveLength(1);
    expect(turn.queued).toEqual([]);
  });
});

describe("who gets a quick reply", () => {
  const facts: SideSendFacts = { personsOwn: true, spoken: false, images: false, command: false, room: false, oneOnOne: true, waitingOnPerson: false, quickUpdates: true, writer: true };

  it("the person's own typed message in their one-to-one chat", () => {
    expect(repliesWhileWorking(facts)).toBe(true);
    expect(repliesWhileWorking({ ...facts, followUp: "steer" })).toBe(true);
  });

  it("never in a room: room messages keep queueing for the room's next turn", () => {
    expect(repliesWhileWorking({ ...facts, room: true })).toBe(false);
    expect(repliesWhileWorking({ ...facts, room: true, oneOnOne: false })).toBe(false);
  });

  it("never for apps, teammates, calls, images, slash commands, chosen waits, open questions, quick updates off or no writer", () => {
    expect(repliesWhileWorking({ ...facts, personsOwn: false })).toBe(false);
    expect(repliesWhileWorking({ ...facts, spoken: true })).toBe(false);
    expect(repliesWhileWorking({ ...facts, images: true })).toBe(false);
    expect(repliesWhileWorking({ ...facts, command: true })).toBe(false);
    expect(repliesWhileWorking({ ...facts, followUp: "queue" })).toBe(false);
    expect(repliesWhileWorking({ ...facts, followUp: "restart" })).toBe(false);
    expect(repliesWhileWorking({ ...facts, oneOnOne: false })).toBe(false);
    expect(repliesWhileWorking({ ...facts, waitingOnPerson: true })).toBe(false);
    expect(repliesWhileWorking({ ...facts, quickUpdates: false })).toBe(false);
    expect(repliesWhileWorking({ ...facts, writer: false })).toBe(false);
  });
});
