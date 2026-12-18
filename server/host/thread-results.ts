import type { WorkOrigin } from "../peer-provenance.ts";
import { lastOutcome } from "../remote-threads/remote-threads.ts";
import { hasQueuedSteeredMessages, queuedThreadPosition } from "../steer-queue.ts";
import type { BotRecord, Store, TaskRecord } from "../store.ts";

export interface ThreadResultsDeps {
  store: Pick<Store, "bots" | "bot" | "activePath" | "onChange" | "taskByThread">;
  busy(botId: string, threadId: string): boolean;
  awaitsAnswerOrHandOff(threadId: string): boolean;
  workUnder(botId: string, threadId: string): boolean;
  deliver(bot: BotRecord, task: TaskRecord, parentThreadId: string, outcome: { ok: boolean; result: string }, origin?: WorkOrigin): void;
}

export const openedOnItself = (bot: BotRecord, task: TaskRecord) => task.openedBy?.botId === bot.id && task.openedBy.threadId && !task.openedBy.roomLane ? task.openedBy.threadId : undefined;

export function createThreadResults(deps: ThreadResultsDeps) {
  const { store } = deps;
  const bootAt = Date.now();
  const watched = new Map<string, { botId: string; origin?: WorkOrigin; deliveredThrough?: string }>();
  const unsettled = new Set<string>();
  for (const bot of store.bots) for (const task of bot.tasks ?? []) if (openedOnItself(bot, task) && task.archivedAt === undefined) watched.set(task.threadId, { botId: bot.id });

  const live = (botId: string, task: TaskRecord) => task.activity === "waiting-on-you" || deps.awaitsAnswerOrHandOff(task.threadId) || deps.busy(botId, task.threadId)
    || queuedThreadPosition(botId, task.threadId) !== null || hasQueuedSteeredMessages(botId, task.threadId);

  function settle(): void {
    for (const [threadId, job] of watched) {
      const bot = store.bot(job.botId);
      const task = bot && store.taskByThread(job.botId, threadId);
      const parentThreadId = bot && task && openedOnItself(bot, task);
      if (!parentThreadId) {
        watched.delete(threadId);
        unsettled.delete(threadId);
        continue;
      }
      if (live(job.botId, task)) {
        unsettled.add(threadId);
        continue;
      }
      if (!unsettled.has(threadId) || deps.workUnder(job.botId, threadId)) continue;
      unsettled.delete(threadId);
      const path = store.activePath(threadId);
      const outcome = lastOutcome(path, job.deliveredThrough ?? path.findLast((row) => row.at <= bootAt)?.id);
      if (!outcome) continue;
      job.deliveredThrough = outcome.messageId;
      deps.deliver(bot, task, parentThreadId, outcome, job.origin);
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
    owes(parentThreadId: string): boolean {
      return [...unsettled].some((threadId) => {
        const job = watched.get(threadId);
        return job !== undefined && store.taskByThread(job.botId, threadId)?.openedBy?.threadId === parentThreadId;
      });
    },
  };
}
