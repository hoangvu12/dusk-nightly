import { isMentionBoundary, isMentionNameContinuation } from "../shared/mention-boundary.ts";
import { resolveMentions } from "../shared/room-mentions.ts";
import type { GroupDefaultResponder } from "../shared/wire.ts";

export function roomDefaultResponder(dm: boolean): GroupDefaultResponder {
  return dm ? { kind: "mentions" } : { kind: "everyone" };
}

export function mentionedBots<T extends { id?: string; name: string; hidden?: boolean }>(text: string, peers: T[], picked: readonly string[] = []): T[] {
  return resolveMentions(text, peers, picked).bots;
}

export function roomResponders<T extends { id: string; name: string; hidden?: boolean }>(
  text: string,
  members: T[],
  everyone: boolean,
  picked: readonly string[] = [],
): T[] {
  const available = members.filter((member) => !member.hidden);
  const tag = "everyone";
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    const candidate = text.slice(at + 1, at + 1 + tag.length);
    if (
      isMentionBoundary(text, at) &&
      candidate.toLocaleLowerCase() === tag &&
      !isMentionNameContinuation(text.slice(at + 1 + tag.length))
    ) {
      return available;
    }
  }
  const { bots, ambiguous } = resolveMentions(text, available, picked);
  const mentioned = bots.filter((bot) => !ambiguous.some((sharing) => sharing.includes(bot)));
  return everyone ? [...mentioned, ...available.filter((member) => !mentioned.includes(member))] : mentioned;
}
