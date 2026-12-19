import type { BotRecord, GroupRecord } from "./store.ts";

export const TEAM_BOTS_SECTION = "Team Bots";

type Source = Pick<BotRecord, "id" | "name" | "title" | "description" | "soul" | "color" | "mascotExpression" | "mascotBody" | "mascotFaceColor"
  | "modelSelection" | "visibility" | "toolScope" | "createdBy" | "reportsTo">;

/** Who the bot is, never what it knows or can sign in to: no memory, chats, connected apps, vault, browser profile or folder. */
export function teamBotProfile(source: Source) {
  return {
    name: source.name, title: source.title, description: source.description, soul: source.soul ?? "", color: source.color,
    ...(source.mascotExpression ? { mascotExpression: source.mascotExpression } : {}),
    ...(source.mascotBody ? { mascotBody: source.mascotBody } : {}),
    ...(source.mascotFaceColor ? { mascotFaceColor: source.mascotFaceColor } : {}),
    modelSelection: structuredClone(source.modelSelection),
    ...(source.visibility ? { visibility: structuredClone(source.visibility) } : {}),
    ...(source.toolScope ? { toolScope: structuredClone(source.toolScope) } : {}),
    ...(source.createdBy ? { createdBy: source.createdBy } : {}),
    ...(source.reportsTo ? { reportsTo: source.reportsTo } : {}),
    section: TEAM_BOTS_SECTION,
    teamBot: true as const,
    teamCopyOf: source.id,
    composio: false,
    readsOtherChats: false,
  };
}

/** Puts each swapped member's Team Bot in its place, keeping order, holds and a chosen responder. */
export function swapRoomMembers(group: Pick<GroupRecord, "memberIds" | "defaultResponder" | "holds" | "heldMessages">, swap: ReadonlyMap<string, string>): void {
  const to = (id: string) => swap.get(id) ?? id;
  group.memberIds = [...new Set(group.memberIds.map(to))];
  const responder = group.defaultResponder;
  if (responder.kind === "member") group.defaultResponder = { ...responder, botId: to(responder.botId) };
  if (responder.kind === "auto" && responder.fallbackBotId) group.defaultResponder = { ...responder, fallbackBotId: to(responder.fallbackBotId) };
  for (const key of ["holds", "heldMessages"] as const) {
    const map = group[key];
    if (map) (group as Record<typeof key, unknown>)[key] = Object.fromEntries(Object.entries(map).map(([botId, value]) => [to(botId), value]));
  }
}
