import { LEGACY } from "../electron/legacy-names.mjs";
import { isMentionBoundary, isMentionNameContinuation } from "../shared/mention-boundary.ts";
import { resolveMentions } from "../shared/room-mentions.ts";
import type { GroupDefaultResponder } from "../shared/wire.ts";

/** A stored or patched room responder, made valid for the room's members. */
export function normalizeGroupDefaultResponder(
  value: unknown,
  memberIds: string[],
  dm = false,
): GroupDefaultResponder {
  if (dm) return { kind: "mentions" };
  if (value && typeof value === "object") {
    const candidate = value as { kind?: unknown; botId?: unknown; fallbackBotId?: unknown; leader?: unknown; by?: unknown };
    if (candidate.kind === "everyone") return { kind: "everyone" };
    if (candidate.kind === "mentions") return { kind: "mentions" };
    if (candidate.kind === "auto") {
      const by = candidate.by === "dusk" || candidate.by === LEGACY.short ? { by: "dusk" as const } : {};
      return typeof candidate.fallbackBotId === "string" && memberIds.includes(candidate.fallbackBotId)
        ? { kind: "auto", fallbackBotId: candidate.fallbackBotId, ...by }
        : { kind: "auto", ...by };
    }
    if (
      candidate.kind === "member" &&
      typeof candidate.botId === "string" &&
      memberIds.includes(candidate.botId)
    ) {
      return { kind: "member", botId: candidate.botId, ...(candidate.leader === true ? { leader: true as const } : {}) };
    }
    // a leader who left hands the room to the first member still in it, so the room keeps a leader
    if (candidate.kind === "member" && candidate.leader === true && memberIds[0]) {
      return { kind: "member", botId: memberIds[0], leader: true };
    }
  }
  if (memberIds.length === 0) return { kind: "mentions" };
  // a room nobody chose for gets one voice, as the app's own rooms do: the first member leads and hands work out
  return memberIds.length === 1 ? { kind: "member", botId: memberIds[0]! } : { kind: "member", botId: memberIds[0]!, leader: true };
}

export function mentionedBots<T extends { id?: string; name: string; hidden?: boolean }>(text: string, peers: T[], picked: readonly string[] = []): T[] {
  return resolveMentions(text, peers, picked).bots;
}

export function roomResponders<T extends { id: string; name: string; hidden?: boolean }>(
  text: string,
  members: T[],
  defaultResponder: GroupDefaultResponder,
  picked: readonly string[] = [],
): T[] {
  const available = members.filter((member) => !member.hidden);
  const everyone = "everyone";
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    const candidate = text.slice(at + 1, at + 1 + everyone.length);
    if (
      isMentionBoundary(text, at) &&
      candidate.toLocaleLowerCase() === everyone &&
      !isMentionNameContinuation(text.slice(at + 1 + everyone.length))
    ) {
      return available;
    }
  }
  const { bots, ambiguous } = resolveMentions(text, available, picked);
  const mentioned = bots.filter((bot) => !ambiguous.some((sharing) => sharing.includes(bot)));
  if (mentioned.length) return mentioned;
  if (defaultResponder.kind === "everyone") return available;
  if (defaultResponder.kind === "member") {
    const lead = available.find((member) => member.id === defaultResponder.botId);
    return lead ? [lead] : [];
  }
  if (defaultResponder.kind === "auto") {
    const fallback = available.find((member) => member.id === defaultResponder.fallbackBotId) ?? available[0];
    return fallback ? [fallback] : [];
  }
  return [];
}
