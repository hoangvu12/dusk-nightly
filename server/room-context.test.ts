import { afterEach, describe, expect, it, vi } from "vitest";

import { RoomContextTracker } from "./room-context.ts";

const IDLE_MS = 10 * 60_000;

describe("room context", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("measures each member per room thread, with the model's window when the driver gave none", () => {
    const rooms = new RoomContextTracker({ idleMs: IDLE_MS });
    rooms.record("room", "scout", { tokens: 0 }, "claude-sonnet-4");
    rooms.record("room", "scout", { tokens: 120_000 }, "claude-sonnet-4");
    rooms.record("room", "pixel", { tokens: 10_000, window: 50_000 }, "anything");
    expect(rooms.member("room", "scout")).toEqual({ tokens: 120_000, window: 200_000 });
    expect(rooms.member("room", "pixel")).toEqual({ tokens: 10_000, window: 50_000 });
    expect(rooms.member("other", "scout")).toBeUndefined();
  });

  it("drops other members' readings when a turn takes their engine's warm process", () => {
    const rooms = new RoomContextTracker({ idleMs: IDLE_MS });
    rooms.dispatched("room", "editor1", "claude");
    rooms.record("room", "editor1", { tokens: 162_000, window: 200_000 }, undefined);
    rooms.dispatched("room", "codex-bot", "codex");
    rooms.record("room", "codex-bot", { tokens: 30_000, window: 200_000 }, undefined);
    rooms.dispatched("room", "editor3", "claude");
    expect(rooms.member("room", "editor1")).toBeUndefined();
    expect(rooms.member("room", "codex-bot")).toEqual({ tokens: 30_000, window: 200_000 });
  });

  it("forgets a reading once its process has idled out, unless a keep-warm hold keeps it", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    let heldUntil: number | undefined;
    const rooms = new RoomContextTracker({ idleMs: IDLE_MS, heldUntil: () => heldUntil });
    rooms.record("room", "editor1", { tokens: 162_000, window: 200_000 }, undefined);
    vi.advanceTimersByTime(IDLE_MS - 1);
    heldUntil = Date.now() + 5 * 60_000;
    vi.advanceTimersByTime(1);
    expect(rooms.member("room", "editor1")).toBeDefined();
    vi.advanceTimersByTime(5 * 60_000);
    expect(rooms.member("room", "editor1")).toBeUndefined();
  });
});
