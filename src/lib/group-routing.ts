import type { Group } from "@/state/store";
import { isMentionBoundary, isMentionNameContinuation } from "../../shared/mention-boundary";
import { resolveMentions } from "../../shared/room-mentions";

export function openTaskWorking(group: Pick<Group, "threadId" | "working" | "tasks">): boolean {
  const task = group.tasks?.find((candidate) => candidate.threadId === group.threadId);
  return task ? Boolean(task.working) : Boolean(group.working);
}

/** Who answers this line, as the room reads it: every member of a room, only who is @mentioned in a bot pair.
 * `ambiguous`: it @-tags a name several members share and none of them was picked from the @ list, so the room refuses
 * it and nobody answers. */
export function roomRouteForComposer<T extends { id: string; name: string; hidden?: boolean }>(
  text: string,
  members: T[],
  dm: boolean,
  picked: readonly string[] = [],
): { responders: T[]; ambiguous: boolean } {
  const available = members.filter((member) => !member.hidden);
  const everyone = "everyone";
  let everyoneAt = -1;
  while ((everyoneAt = text.indexOf("@", everyoneAt + 1)) !== -1) {
    if (
      isMentionBoundary(text, everyoneAt)
      && text.slice(everyoneAt + 1, everyoneAt + 1 + everyone.length).toLowerCase() === everyone
      && !isMentionNameContinuation(text.slice(everyoneAt + 1 + everyone.length))
    ) {
      return { responders: available, ambiguous: false };
    }
  }
  const mentioned = resolveMentions(text, available, picked);
  if (mentioned.ambiguous.length) return { responders: [], ambiguous: true };
  return { responders: dm ? mentioned.bots : available, ambiguous: false };
}
