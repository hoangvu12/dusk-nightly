import { describe, expect, it, vi } from "vitest";
import type { RuntimeEvent } from "../contracts.ts";
import { createTurnSends, resumeOnce, ROOM_SENDS_PER_TURN } from "./turn-sends.ts";

const THREAD = "th";
const at = (fields: Record<string, unknown>) => ({ eventId: "e", provider: "codex", threadId: THREAD, turnId: "t1", createdAt: "2026-12-18T00:00:00.000Z", ...fields }) as unknown as RuntimeEvent;
const started = at({ type: "turn.started" });
const call = (itemId: string, input: Record<string, unknown>, done = false) =>
  at({ type: done ? "item.completed" : "item.started", itemType: "tool", itemId, title: "mcp__agents__send_message", input: JSON.stringify(input), ...(done ? { ok: true } : {}) });

function fixture(onPublish?: (sends: ReturnType<typeof createTurnSends>, text: string) => void) {
  const published: string[] = [], interrupted: string[] = [], logged: string[] = [];
  const sends = createTurnSends({
    publishUnreported: (_threadId, sent) => { published.push(sent.text); onPublish?.(sends, sent.text); },
    interrupt: (threadId) => interrupted.push(threadId),
    log: (line) => logged.push(line),
  });
  return { sends, published, interrupted, logged };
}

describe("a turn whose reply stayed private", () => {
  it("gets one resume when it wrote text after its last tool call and sent nothing to end on, and logs both outcomes", () => {
    const { sends, logged } = fixture();
    sends.mark(started);
    sends.landed(THREAD, { text: "Checking the fares." }, "posted");
    sends.tool(THREAD);
    sends.privateText(THREAD, "Fares are up 4% this week.");
    expect(sends.endedNeedingResume(THREAD, "codex")).toBe(true);

    sends.resuming(THREAD);
    sends.mark(started);
    sends.privateText(THREAD, "Fares are up 4% this week.");
    expect(sends.endedNeedingResume(THREAD, "codex")).toBe(false);

    sends.resuming(THREAD);
    sends.mark(started);
    sends.landed(THREAD, { text: "Fares are up 4% this week.", endTurn: true }, "posted");
    expect(sends.endedNeedingResume(THREAD, "codex")).toBe(false);
    expect(logged).toEqual([
      "reply delivery: codex ended with its reply private; resuming once",
      "reply delivery: codex sent nothing after the resume",
      "reply delivery: codex recovered after the resume",
    ]);
  });

  it("gets none when it ended on a send, said nothing, or only worked after it spoke", () => {
    const ended = fixture();
    ended.sends.mark(started);
    ended.sends.privateText(THREAD, "Here is what I found.");
    ended.sends.landed(THREAD, { text: "Fares are up 4%.", endTurn: true }, "posted");
    expect(ended.sends.endedNeedingResume(THREAD, "claude")).toBe(false);

    const quiet = fixture();
    quiet.sends.mark(started);
    quiet.sends.privateText(THREAD, "  ");
    expect(quiet.sends.endedNeedingResume(THREAD, "claude")).toBe(false);

    const toolLast = fixture();
    toolLast.sends.mark(started);
    toolLast.sends.privateText(THREAD, "Saving the file now.");
    toolLast.sends.tool(THREAD);
    expect(toolLast.sends.endedNeedingResume(THREAD, "claude")).toBe(false);
    expect([ended, quiet, toolLast].flatMap((one) => one.logged)).toEqual([]);
  });

  it("gets none when it ended on a message the chat already shows", () => {
    const { sends } = fixture();
    sends.mark(started);
    sends.privateText(THREAD, "Fares are up 4%.");
    sends.landed(THREAD, { text: "Fares are up 4%.", endTurn: true }, "repeated");
    expect(sends.endedNeedingResume(THREAD, "pi")).toBe(false);
  });
});

describe("what a send_message call is told", () => {
  it("says what the chat did with the message", () => {
    const { sends, published } = fixture();
    sends.mark(started);
    sends.landed(THREAD, { text: "On it." }, "posted");
    sends.landed(THREAD, { text: "Done." }, "repeated");
    sends.landed(THREAD, { text: "Late." }, "stopped");
    expect(sends.deliver(THREAD, { text: "On it.", endTurn: false })).toEqual({ text: "Sent." });
    expect(sends.deliver(THREAD, { text: "Done.", endTurn: false })).toEqual({ text: "Not sent again: the chat already shows this message." });
    expect(sends.deliver(THREAD, { text: "Late.", endTurn: false })).toEqual({ text: "Not sent: the person stopped this turn.", isError: true });
    expect(published).toEqual([]);
  });

  it("posts a send the engine's own report did not carry, and says when nothing reached the chat", () => {
    const posting = fixture((sends, text) => sends.landed(THREAD, { text }, "posted"));
    posting.sends.mark(started);
    expect(posting.sends.deliver(THREAD, { text: "Fares are up 4%.", endTurn: true })).toEqual({ text: "Sent." });
    expect(posting.published).toEqual(["Fares are up 4%."]);

    const lost = fixture();
    lost.sends.mark(started);
    expect(lost.sends.deliver(THREAD, { text: "Fares are up 4%.", endTurn: false })).toEqual({ text: "Not sent: nothing reached the chat.", isError: true });
  });
});

describe("a send that ends its turn", () => {
  it("stops the engine at its next step and finishes the turn as one that ran to its end", () => {
    const { sends, interrupted } = fixture();
    sends.mark(started);
    sends.mark(call("ack", { text: "On it." }));
    sends.mark(call("ack", { text: "On it." }, true));
    sends.mark(at({ type: "content.delta", streamKind: "assistant_text", delta: "x" }));
    expect(interrupted).toEqual([]);

    sends.mark(call("last", { text: "Fares are up 4%.", end_turn: true }));
    sends.mark(at({ type: "turn.progress", activity: "thinking" }));
    expect(interrupted).toEqual([]);
    sends.mark(call("last", { text: "Fares are up 4%.", end_turn: true }, true));
    sends.mark(at({ type: "content.delta", streamKind: "assistant_text", delta: "Anything" }));
    sends.mark(at({ type: "item.started", itemType: "tool", itemId: "x", title: "Bash" }));
    expect(interrupted).toEqual([THREAD]);

    const error = at({ type: "runtime.error", message: "interrupted" });
    expect(sends.isEndSendStopError(error)).toBe(true);
    expect(sends.mark(at({ type: "turn.completed", ok: false, stopReason: "interrupted" }))).toMatchObject({ type: "turn.completed", ok: true, stopReason: "end_turn" });
  });

  it("lets a call already running in the send's step finish, and stops the engine at its next step", () => {
    const { sends, interrupted } = fixture();
    sends.mark(started);
    sends.mark(call("last", { text: "Booked, details below.", end_turn: true }));
    sends.mark(at({ type: "item.started", itemType: "tool", itemId: "save", title: "attach_file" }));
    sends.mark(call("last", { text: "Booked, details below.", end_turn: true }, true));
    sends.mark(at({ type: "item.completed", itemType: "tool", itemId: "save", title: "attach_file", ok: true }));
    expect(interrupted).toEqual([]);
    sends.mark(at({ type: "content.delta", streamKind: "assistant_text", delta: "Also" }));
    expect(interrupted).toEqual([THREAD]);
  });

  it("leaves an engine's errors alone in a turn no send ended", () => {
    const { sends } = fixture();
    sends.mark(started);
    const failed = at({ type: "turn.completed", ok: false, stopReason: "error" });
    expect(sends.mark(failed)).toBe(failed);
    expect(sends.isEndSendStopError(at({ type: "runtime.error", message: "boom" }))).toBe(false);
  });

  it("asks Claude Code to stop after a send that ends its turn, and only then", () => {
    const { sends } = fixture();
    expect(sends.stopsAfterPostToolUse({ tool_name: "mcp__agents__send_message", tool_input: { text: "Done.", end_turn: true } })).toBe(true);
    expect(sends.stopsAfterPostToolUse({ tool_name: "mcp__agents__send_message", tool_input: { text: "On it." } })).toBe(false);
    expect(sends.stopsAfterPostToolUse({ tool_name: "Bash", tool_input: { text: "Done.", end_turn: true } })).toBe(false);
  });
});

describe("the resume after a reply that stayed private", () => {
  it("tells the engine to send only what it owes and its last send did not say", () => {
    vi.useFakeTimers();
    const notes: string[] = [];
    resumeOnce({ busy: () => false, start: async (note) => { notes.push(note); } });
    vi.runAllTimers();
    vi.useRealTimers();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("If they are owed it and your last send did not say it, send it now with send_message; otherwise send nothing.");
  });
});

describe("a room turn's sends", () => {
  it("delivers at most three, private ones included, across a resumed attempt of the same turn, and starts over on the next turn", () => {
    const sends = createTurnSends({ sendCap: () => ROOM_SENDS_PER_TURN, publishUnreported: () => {}, interrupt: () => {} });
    const land = (text: string, outcome: "posted" | "private") => {
      if (!sends.admits(THREAD)) sends.landed(THREAD, { text }, "capped");
      else sends.landed(THREAD, { text }, outcome);
      return sends.deliver(THREAD, { text, endTurn: false });
    };
    sends.mark(started);
    expect(land("One.", "posted")).toEqual({ text: "Sent." });
    expect(land("Just for you.", "private")).toEqual({ text: "Sent privately to your person." });
    sends.mark(started);
    expect(land("Three.", "posted")).toEqual({ text: "Sent." });
    expect(land("Four.", "posted")).toEqual({ text: "Not sent: a turn in a room sends at most 3 messages. End your turn.", isError: true });
    sends.mark(at({ type: "turn.started", turnId: "t2" }));
    expect(sends.admits(THREAD)).toBe(true);
  });

  it("has no limit outside a room", () => {
    const sends = createTurnSends({ publishUnreported: () => {}, interrupt: () => {} });
    sends.mark(started);
    for (let n = 0; n < 5; n++) sends.landed(THREAD, { text: `Line ${n}.` }, "posted");
    expect(sends.admits(THREAD)).toBe(true);
  });
});
