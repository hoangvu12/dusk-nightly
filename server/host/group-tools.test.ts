import { describe, expect, it } from "vitest";
import { PASS } from "../routes/table.ts";
import type { BotRecord, GroupRecord } from "../store.ts";
import { GROUP_BOTS_PATH, GROUP_CHAT_PATH, createGroupTools } from "./group-tools.ts";

const room = { id: "g1", name: "Launch", threadId: "room-t", memberIds: ["a", "b", "gone"] } as GroupRecord;
const pair = { id: "g2", name: "a & b", threadId: "pair-t", memberIds: ["a", "b"], dm: true } as GroupRecord;
const bots: Record<string, BotRecord> = {
  a: { id: "a", name: "Nova", title: "Writer" } as BotRecord,
  b: { id: "b", name: "Quill" } as BotRecord,
  gone: { id: "gone", name: "Old", hidden: true } as BotRecord,
};
const lines = Array.from({ length: 45 }, (_, i) => ({ id: `m${i}`, text: `line ${i}` }));
const tools = createGroupTools({
  room: (threadId) => [room, pair].find((group) => group.threadId === threadId),
  bot: (id) => bots[id] ?? null,
  window: () => ({ text: "", lines, order: [], readable: [] }),
});

function call(path: string, botId: string, threadId: string, query = "") {
  let answer: { status: number; body: Record<string, unknown> } | undefined;
  const passed = tools.internal({ method: "GET", path, url: new URL(`http://x${path}${query}`), botId, threadId, json: (status, body) => { answer = { status, body }; } });
  return passed === PASS ? PASS : answer!;
}

describe("group tools", () => {
  it("lists the room's visible bots and marks the caller", () => {
    expect(call(GROUP_BOTS_PATH, "b", "room-t")).toEqual({ status: 200, body: { room: "Launch", bots: [{ id: "a", name: "Nova", title: "Writer" }, { id: "b", name: "Quill", you: true }] } });
  });

  it("pages the room conversation backwards from the newest", () => {
    const newest = call(GROUP_CHAT_PATH, "a", "room-t", "?limit=20");
    expect(newest).toMatchObject({ status: 200, body: { earlier: "m25" } });
    expect((newest as { body: { messages: unknown[] } }).body.messages).toEqual(lines.slice(25));
    const oldest = call(GROUP_CHAT_PATH, "a", "room-t", "?before=m25&limit=100");
    expect(oldest).toEqual({ status: 200, body: { room: "Launch", messages: lines.slice(0, 25) } });
  });

  it("answers only a member of a group room", () => {
    expect(call(GROUP_BOTS_PATH, "c", "room-t")).toMatchObject({ status: 403 });
    expect(call(GROUP_CHAT_PATH, "a", "pair-t")).toMatchObject({ status: 403 });
    expect(call(GROUP_CHAT_PATH, "a", "solo-t")).toMatchObject({ status: 403 });
    expect(call("/api/internal/other", "a", "room-t")).toBe(PASS);
  });
});
