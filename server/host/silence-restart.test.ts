import { describe, expect, it } from "vitest";

import type { RuntimeEvent } from "../contracts.ts";
import type { WatchedTurn } from "../turn-watchdog.ts";
import { createSilenceRestart } from "./silence-restart.ts";

const SILENT_MS = 5 * 60_000;

function harness(options: { oneOnOne?: boolean; held?: boolean } = {}) {
  const stops: Array<{ threadId: string; line: string }> = [];
  const carried: Array<{ botId: string; threadId: string; note: string }> = [];
  const logs: string[] = [];
  const restart = createSilenceRestart({
    oneOnOneBot: () => (options.oneOnOne === false ? null : "bot-1"),
    enginePid: () => process.pid,
    stop: async (threadId, line) => { stops.push({ threadId, line }); },
    carryOnHeld: () => options.held === true,
    carryOn: async (botId, threadId, note) => { carried.push({ botId, threadId, note }); },
    log: (line) => logs.push(line),
    now: () => Date.parse("2026-01-01T00:05:00.000Z"),
    later: (run) => run(),
  });
  const turn: WatchedTurn = { threadId: "thread-1", botId: "bot-1", startedAt: 0, lastEventAt: 0, waitingOnHuman: false,
    waitingOnComputer: false, runningToolTitles: new Map([["tool-1", "Agent"]]), sentToolHeartbeat: true };
  const ended = (type: "turn.completed" | "session.exited" = "turn.completed") =>
    restart.onEvent({ eventId: "e", provider: "claudeAgent", threadId: "thread-1", createdAt: "", type, ...(type === "turn.completed" ? { ok: false, stopReason: "interrupted" } : {}) } as RuntimeEvent);
  return { restart, turn, stops, carried, logs, ended };
}

describe("silence restart", () => {
  it("logs what it knows, stops the silent turn, and once it has ended carries the task on in the same chat", () => {
    const h = harness();
    expect(h.restart.restartIfOneOnOne(h.turn, SILENT_MS)).toBe(true);
    expect(h.logs).toEqual([`[turn] thread-1: engine silent for 5 min with Agent open (last event 2026-01-01T00:00:00.000Z, engine pid ${process.pid} alive); restarting the turn`]);
    expect(h.stops).toEqual([{ threadId: "thread-1", line: "Restarted a step that had gone silent for 5 min" }]);
    expect(h.carried).toEqual([]);
    h.ended();
    expect(h.carried).toEqual([{ botId: "bot-1", threadId: "thread-1", note: expect.stringContaining('went silent for 5 min while "Agent" ran, so it was restarted') }]);
    h.ended();
    expect(h.carried).toHaveLength(1);
  });

  it("leaves a thread that is not a one-on-one chat to the usual stall path", () => {
    const h = harness({ oneOnOne: false });
    expect(h.restart.restartIfOneOnOne(h.turn, SILENT_MS)).toBe(false);
    h.ended();
    expect(h.stops).toEqual([]);
    expect(h.carried).toEqual([]);
  });

  it("carries nothing on when the person has already sent the next message", () => {
    const h = harness({ held: true });
    h.restart.restartIfOneOnOne(h.turn, SILENT_MS);
    h.ended("session.exited");
    expect(h.carried).toEqual([]);
  });
});
