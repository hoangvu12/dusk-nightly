import { conversationOfRun } from "../room-member-runs.ts";
import { PASS } from "../routes/table.ts";
import type { BotRecord, GroupRecord } from "../store.ts";
import type { RoomWindow } from "./room-transcript.ts";

export const GROUP_BOTS_PATH = "/api/internal/group-bots";
export const GROUP_CHAT_PATH = "/api/internal/group-chat";
const PAGE = 30;
const MAX_PAGE = 100;

export interface GroupToolsDeps {
  room(threadId: string): GroupRecord | undefined;
  bot(id: string): BotRecord | null;
  window(threadId: string, readerBotId: string): RoomWindow;
}

type Answer = { status: number; body: Record<string, unknown> };

export function createGroupTools(deps: GroupToolsDeps) {
  function roomOf(botId: string, threadId: string): GroupRecord | Answer {
    const room = deps.room(threadId);
    if (!room || room.dm) return { status: 403, body: { error: "This works only in a group room." } };
    if (!room.memberIds.includes(botId)) return { status: 403, body: { error: "You are not a member of this room." } };
    return room;
  }

  function bots(botId: string, threadId: string): Answer {
    const room = roomOf(botId, threadId);
    if (!("memberIds" in room)) return room;
    const members = room.memberIds.flatMap((id) => {
      const member = deps.bot(id);
      return member && !member.hidden ? [{ id: member.id, name: member.name, ...(member.title ? { title: member.title } : {}), ...(member.id === botId ? { you: true } : {}) }] : [];
    });
    return { status: 200, body: { room: room.name, bots: members } };
  }

  function chat(botId: string, threadId: string, query: URLSearchParams): Answer {
    const room = roomOf(botId, threadId);
    if (!("memberIds" in room)) return room;
    const limit = Math.min(MAX_PAGE, Math.max(1, Number(query.get("limit")) || PAGE));
    const lines = deps.window(conversationOfRun(threadId), botId).lines;
    const before = query.get("before");
    const end = before ? lines.findIndex((line) => line.id === before) : lines.length;
    if (end < 0) return { status: 404, body: { error: "No message with that id in this room's conversation." } };
    const page = lines.slice(Math.max(0, end - limit), end);
    return { status: 200, body: { room: room.name, messages: page, ...(end - page.length > 0 ? { earlier: page[0]!.id } : {}) } };
  }

  return {
    internal(ctx: { method: string; path: string; url: URL; botId: string; threadId: string; json: (status: number, body: Record<string, unknown>) => void }): typeof PASS | void {
      if (ctx.method !== "GET" || (ctx.path !== GROUP_BOTS_PATH && ctx.path !== GROUP_CHAT_PATH)) return PASS;
      const answer = ctx.path === GROUP_BOTS_PATH ? bots(ctx.botId, ctx.threadId) : chat(ctx.botId, ctx.threadId, ctx.url.searchParams);
      ctx.json(answer.status, answer.body);
    },
  };
}
