import { describe, expect, it } from "vitest";
import type { RuntimeEvent } from "../contracts.ts";
import type { Message } from "../store.ts";
import { createStreamedReply, runsNotice } from "./streamed-reply.ts";

const THREAD = "thread";

function fixture({ bySend = false, messages = [] as Partial<Message>[] } = {}) {
  const rows = messages as Message[];
  const patched: Array<{ id: string; patch: Partial<Message> }> = [];
  const replies = createStreamedReply({
    store: {
      messagesFor: () => rows,
      patchMessage: (_threadId, id, patch) => { patched.push({ id, patch }); return null; },
    },
    speaksBySend: () => bySend,
  });
  return { replies, patched };
}

const delta = (text: string, turnId = "turn") =>
  ({ type: "content.delta", streamKind: "assistant_text", delta: text, threadId: THREAD, turnId }) as RuntimeEvent;
const item = (text: string, turnId = "turn") =>
  ({ type: "item.completed", itemType: "assistant_text", text, threadId: THREAD, turnId }) as RuntimeEvent;
const sent = (text: string) => ({ ...item(text), sent: true }) as RuntimeEvent;

describe("what of a streaming reply reaches the chat", () => {
  it("passes other events and reply text through untouched where the engine's text is its reply", () => {
    const { replies } = fixture();
    const tool = { type: "item.completed", itemType: "tool", ok: true, threadId: THREAD } as RuntimeEvent;
    expect(replies.shown(tool, false)).toBe(tool);
    const words = delta("On it");
    expect(replies.shown(words, false)).toBe(words);
    const done = item("On it, checking.");
    expect(replies.shown(done, false)).toBe(done);
    expect(replies.isPrivate(done)).toBe(false);
  });

  it("shows only the bot's sends where it speaks by send_message, and none of its other text", () => {
    const { replies } = fixture({ bySend: true });
    expect(replies.shown(delta("Let me think about"), false)).toBeNull();
    expect(replies.shown(item("Let me think about the fares."), false)).toBeNull();
    expect(replies.isPrivate(item("Let me think about the fares."))).toBe(true);
    const answer = sent("Fares are up 4% this week.");
    expect(replies.isPrivate(answer)).toBe(false);
    expect(replies.shown(answer, false)).toBe(answer);
  });

  it("keeps what streamed before the person's Stop, hands it over once, and shows nothing after", () => {
    const { replies } = fixture();
    replies.turnStarted(THREAD);
    replies.shown(delta("Half an "), false);
    replies.shown(delta("answer"), false);
    expect(replies.shown(delta(" that never lands"), true)).toBeNull();
    expect(replies.shown(item("Half an answer that never lands"), true)).toBeNull();
    expect(replies.takeKept(THREAD)).toBe("Half an answer");
    expect(replies.takeKept(THREAD)).toBe("");
    expect(replies.keptAtTurnEnd(THREAD, "turn")).toBe("");
    replies.replyEnded(THREAD);
    expect(replies.keptAtTurnEnd(THREAD, "turn")).toBe("");
  });

  it("ends the kept words where the person's app had shown them", () => {
    const streaming = fixture();
    streaming.replies.shown(delta("One two three"), false);
    streaming.replies.saidAtStop(THREAD, "One two");
    expect(streaming.replies.keptAtTurnEnd(THREAD, "turn")).toBe("One two");

    const landed = fixture({ messages: [{ id: "bubble", role: "bot", kind: "text", turnId: "turn", text: "One two three" }] });
    landed.replies.saidAtStop(THREAD, "One two");
    expect(landed.replies.keptAtTurnEnd(THREAD, "turn")).toBe("");
    expect(landed.patched).toEqual([{ id: "bubble", patch: { text: "One two" } }]);
  });
});

describe("runsNotice", () => {
  it("is true only while a notice runs in that thread", () => {
    const nodes = [{ threadId: "th_1", status: "running", mode: "notify" }, { threadId: "th_2", status: "running", mode: "work" }, { threadId: "th_3", status: "completed", mode: "notify" }];
    expect(runsNotice(nodes, "th_1")).toBe(true);
    expect(runsNotice(nodes, "th_2")).toBe(false);
    expect(runsNotice(nodes, "th_3")).toBe(false);
    expect(runsNotice(nodes, "th_9")).toBe(false);
  });
});
