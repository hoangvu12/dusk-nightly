import type { WorkOrigin } from "../peer-provenance.ts";
import { lastOutcome } from "../remote-threads/remote-threads.ts";
import { hasQueuedSteeredMessages, queuedThreadPosition } from "../steer-queue.ts";
import type { BotRecord, Store, TaskRecord } from "../store.ts";

export interface ThreadResultsDeps {
  store: Pick<Store, "bots" | "bot" | "activePath" | "onChange" | "taskByThread">;
  busy(botId: string, threadId: string): boolean;
  awaitsAnswerOrHandOff(threadId: string): boolean;
  deliver(bot: BotRecord, task: TaskRecord, parentThreadId: string, outcome: { ok: boolean; result: string }, origin?: WorkOrigin): void;
}

export const openedOnItself = (bot: BotRecord, task: TaskRecord) => task.openedBy?.botId === bot.id && task.openedBy.threadId && !task.openedBy.roomLane ? task.openedBy.threadId : undefined;

export function createThreadResults(deps: ThreadResultsDeps) {
  const { store } = deps;
  const watched = new Map<string, { botId: string; origin?: WorkOrigin }>();
  const unsettled = new Set<string>();
  const reported = new Map<string, string>();
  for (const bot of store.bots) for (const task of bot.tasks ?? []) if (openedOnItself(bot, task) && task.archivedAt === undefined) watched.set(task.threadId, { botId: bot.id });

  const live = (botId: string, task: TaskRecord) => task.activity === "waiting-on-you" || deps.awaitsAnswerOrHandOff(task.threadId) || deps.busy(botId, task.threadId)
    || queuedThreadPosition(botId, task.threadId) !== null || hasQueuedSteeredMessages(botId, task.threadId);

  function settle(): void {
    for (const [threadId, { botId, origin }] of watched) {
      const bot = store.bot(botId);
      const task = bot && store.taskByThread(botId, threadId);
      const parentThreadId = bot && task && openedOnItself(bot, task);
      if (!parentThreadId) {
        watched.delete(threadId);
        continue;
      }
      if (live(botId, task)) {
        unsettled.add(threadId);
        continue;
      }
      if (!unsettled.has(threadId)) continue;
      const outcome = lastOutcome(store.activePath(threadId));
      if (!outcome) continue;
      unsettled.delete(threadId);
      if (reported.get(threadId) === outcome.messageId) continue;
      reported.set(threadId, outcome.messageId);
      deps.deliver(bot, task, parentThreadId, outcome, origin);
    }
  }

  let settling = false;
  store.onChange(() => {
    if (settling || !watched.size) return;
    settling = true;
    setImmediate(() => {
      settling = false;
      settle();
    });
  });

  return {
    opened(botId: string, threadId: string, origin: WorkOrigin): void {
      watched.set(threadId, { botId, origin });
      unsettled.add(threadId);
    },
  };
}
