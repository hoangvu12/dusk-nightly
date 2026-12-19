import { describe, expect, it } from "vitest";

import { decideRoomPost, emptyRoomPostLog, type RoomPostLog } from "./room-post-loop.ts";

const T0 = 1_760_000_000_000;

const post = (log: RoomPostLog, botId: string, text: string, now: number) => decideRoomPost(log, { botId, botName: botId, text, now });

const seed = (entries: Array<{ botId: string; text: string; now: number }>): RoomPostLog => {
  let log = emptyRoomPostLog();
  for (const entry of entries) {
    const decision = post(log, entry.botId, entry.text, entry.now);
    if (!decision.allowed) throw new Error(`seed post was refused: ${decision.refusal}`);
    log = decision.log;
  }
  return log;
};

const ringSetUp = (): RoomPostLog => seed([
  { botId: "a", text: "one", now: T0 },
  { botId: "b", text: "two", now: T0 + 1_000 },
  { botId: "c", text: "three", now: T0 + 2_000 },
]);

describe("decideRoomPost", () => {
  it("allows the first post into a quiet room and records it", () => {
    const decision = post(emptyRoomPostLog(), "a", "hello", T0);
    expect(decision.allowed).toBe(true);
    expect(decision.log.posts).toEqual([{ botId: "a", text: "hello", at: T0 }]);
  });

  it("refuses an identical repost inside the duplicate window and allows it after", () => {
    const log = seed([{ botId: "a", text: "same", now: T0 }]);
    const soon = post(log, "a", "same", T0 + 59_999);
    expect(soon.allowed === false && soon.refusal).toBe("duplicate");
    expect(soon.allowed === false && soon.message).toMatch(/do not post it again/i);
    expect(post(log, "a", "same", T0 + 60_001).allowed).toBe(true);
  });

  it("lets a different bot say the same words", () => {
    expect(post(seed([{ botId: "a", text: "same", now: T0 }]), "b", "same", T0 + 10).allowed).toBe(true);
  });

  it("closes the room when a third bot hands the loop back to the first, until the cooldown passes", () => {
    const closing = post(ringSetUp(), "a", "four", T0 + 3_000);
    expect(closing.allowed === false && closing.refusal).toBe("ring");
    expect(closing.allowed === false && closing.message).toMatch(/do not retry/i);

    const afterwards = post(closing.log, "d", "unrelated", T0 + 4_000);
    expect(afterwards.allowed === false && afterwards.refusal).toBe("breaker");
    expect(post(closing.log, "d", "unrelated", T0 + 3_000 + 5 * 60_000 + 1).allowed).toBe(true);
  });

  it("lets two bots go back and forth, and many posts in a row, as a conversation", () => {
    let log = emptyRoomPostLog();
    for (let i = 0; i < 12; i += 1) {
      const decision = post(log, i % 2 ? "b" : "a", `turn ${i}`, T0 + i * 100);
      expect(decision.allowed).toBe(true);
      log = decision.log;
    }
  });

  it("forgets posts older than every window it consults", () => {
    const decision = post(seed([{ botId: "a", text: "ancient", now: T0 }]), "a", "fresh", T0 + 2 * 60_000 + 1);
    expect(decision.allowed).toBe(true);
    expect(decision.log.posts.map((entry) => entry.text)).toEqual(["fresh"]);
  });
});
