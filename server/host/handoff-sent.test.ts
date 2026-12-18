import { describe, expect, it } from "vitest";

import { awayStart, outsideRoomNote, sentRow } from "./handoff-sent.ts";

const sender = { id: "chief", name: "Chief", color: "blue" };
const recipient = { id: "buyer", name: "Buyer Research", color: "green" };
const sales = { id: "sales", name: "Sales", here: true };

describe("sentRow", () => {
  it("says a bot outside the addressed room got the work directly, and links to its thread", () => {
    const row = sentRow({ sender, recipient, threadId: "buyer-work", title: "@Chief · work", room: sales, via: "direct" });
    expect(row).toMatchObject({
      tool: { name: "Sent to Buyer Research directly: it isn't in this room.", ok: true },
      sentDirectly: { name: "Buyer Research" },
      threadRef: { botId: "buyer", threadId: "buyer-work", title: "@Chief · work" },
    });
    expect(row.comm).toBeUndefined();
    const elsewhere = sentRow({ sender, recipient, threadId: "buyer-work", room: { ...sales, here: false }, via: "direct" });
    expect(elsewhere.tool?.name).toBe("Sent to Buyer Research directly: it isn't in Sales.");
    expect(elsewhere.sentDirectly).toEqual({ name: "Buyer Research", room: "Sales" });
  });

  it("keeps the room chip, the lane link and a plain direct hand-off as they were", () => {
    expect(sentRow({ sender, recipient, threadId: "sales-thread", room: { ...sales, here: false }, via: "room", reason: "why" })).toMatchObject({
      tool: { name: "Sent to Buyer Research · Sales", ok: true, output: "why" },
      comm: { groupId: "sales", threadId: "sales-thread", withBotId: "buyer" },
    });
    const lane = sentRow({ sender, recipient, threadId: "lane", title: "Sales · job", room: sales, via: "lane" });
    expect([lane.tool?.name, lane.threadRef?.threadId, lane.sentDirectly]).toEqual(["Sent to Buyer Research", "lane", undefined]);
    const direct = sentRow({ sender, recipient, threadId: "buyer-work", via: "direct" });
    expect([direct.tool?.name, direct.threadRef?.title, direct.sentDirectly]).toEqual(["Sent to Buyer Research", "Teammate work", undefined]);
  });

  it("keeps the whole brief, lines and all, for the exchange the chat opens", () => {
    const brief = "What do you do?\nGive me a short answer, then three examples of work you have done.";
    expect(sentRow({ sender, recipient, threadId: "t", via: "direct", brief }).handoff?.text).toBe(brief);
    expect(sentRow({ sender, recipient, threadId: "t", via: "direct", brief: "x".repeat(3_000) }).handoff?.text).toHaveLength(2_000);
  });
});

describe("outsideRoomNote", () => {
  it("leads a receipt only when the bot isn't in the room the work was addressed to", () => {
    expect(outsideRoomNote(sales, "direct")).toBe("it isn't in this room, so it got this directly: ");
    expect(outsideRoomNote({ ...sales, here: false }, "direct")).toBe("it isn't in Sales, so it got this directly: ");
    expect(outsideRoomNote(sales, "room")).toBe("");
    expect(outsideRoomNote(undefined, "direct")).toBe("");
  });
});

describe("awayStart", () => {
  it("says what the other device found in the teammate's thread, and claims nothing when it did not say", () => {
    expect(awayStart("Scout", "idle")).toBe("Scout starts it there now");
    expect(awayStart("Scout", "busy")).toBe("it runs there as Scout after the work still going in that thread");
    expect(awayStart("Scout", "full")).toBe("it runs there as Scout once Scout is free of its other work there");
    expect(awayStart("Scout", undefined)).toBe("it runs there as Scout");
  });
});
