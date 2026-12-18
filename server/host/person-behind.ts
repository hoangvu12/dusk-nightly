import { chiefLevel } from "../chief-level.ts";
import type { BotRecord } from "../store.ts";

export interface PersonBehindDeps {
  isUnattended(botId: string, threadId: string): boolean;
  /** The work in this thread was started by an outside event. */
  startedOutside(threadId: string): boolean;
  guestDriven(threadId: string): boolean;
  confined(threadId: string): boolean;
}

export function createPersonBehind(deps: PersonBehindDeps) {
  const unattendedWork = (botId: string, threadId: string): boolean => deps.isUnattended(botId, threadId) || deps.startedOutside(threadId);

  const actsForPerson = (bot: BotRecord, threadId: string): boolean =>
    chiefLevel(bot) && !unattendedWork(bot.id, threadId) && !deps.guestDriven(threadId) && !deps.confined(threadId);

  return { unattendedWork, actsForPerson };
}
