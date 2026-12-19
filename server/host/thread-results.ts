import { conversationsDb } from "../message-db.ts";
import type { WorkOrigin } from "../peer-provenance.ts";
import { lastOutcome } from "../remote-threads/remote-threads.ts";
import { hasQueuedSteeredMessages, queuedThreadPosition } from "../steer-queue.ts";
import type { BotRecord, Store, TaskRecord } from "../store.ts";

export interface ThreadOutcome { messageId: string; ok: boolean; result: string }

export interface ThreadResultsDeps {
  store: Pick<Store, "bots" | "bot" | "activePath" | "onChange" | "taskByThread">;
  busy(botId: string, threadId: string): boolean;
  awaitsAnswerOrHandOff(threadId: string): boolean;
  workUnder(botId: string, threadId: string): boolean;
  deliver(bot: BotRecord, task: TaskRecord, parentThreadId: string, outcome: ThreadOutcome, accepted: () => void, origin?: WorkOrigin): void;
}

export const openedOnItself = (bot: BotRecord, task: TaskRecord) => task.openedBy?.botId === bot.id && task.openedBy.threadId && !task.openedBy.roomLane ? task.openedBy.threadId : undefined;

const db = () => conversationsDb();

const lastRecorded = (threadId: string) =>
  (db().prepare("SELECT message_id FROM thread_results WHERE thread_id = ? ORDER BY at DESC, rowid DESC LIMIT 1").get(threadId) as { message_id: string } | undefined)?.message_id;

function record(botId: string, threadId: string, parentThreadId: string, outcome: ThreadOutcome, origin?: WorkOrigin): boolean {
  const added = db().prepare("INSERT OR IGNORE INTO thread_results (thread_id, message_id, bot_id, parent_thread, ok, result, origin, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(threadId, outcome.messageId, botId, parentThreadId, outcome.ok ? 1 : 0, outcome.result, origin ? JSON.stringify(origin) : null, Date.now());
  return added.changes > 0;
}

const markDelivered = (threadId: string, messageId: string) =>
  void db().prepare("UPDATE thread_results SET delivered_at = ? WHERE thread_id = ? AND message_id = ? AND delivered_at IS NULL").run(Date.now(), threadId, messageId);

export function createThreadResults(deps: ThreadResultsDeps) {
  const { store } = deps;
  const bootAt = Date.now();
  const watched = new Map<string, { botId: string; origin?: WorkOrigin; deliveredThrough?: string }>();
  const unsettled = new Set<string>();
  for (const bot of store.bots) for (const task of bot.tasks ?? []) {
    if (!openedOnItself(bot, task) || task.archivedAt !== undefined) continue;
    const deliveredThrough = lastRecorded(task.threadId);
    watched.set(task.threadId, { botId: bot.id, ...(deliveredThrough ? { deliveredThrough } : {}) });
    if (deliveredThrough) unsettled.add(task.threadId);
  }

  const live = (botId: string, task: TaskRecord) => task.activity === "waiting-on-you" || deps.awaitsAnswerOrHandOff(task.threadId) || deps.busy(botId, task.threadId)
    || queuedThreadPosition(botId, task.threadId) !== null || hasQueuedSteeredMessages(botId, task.threadId);

  function hand(bot: BotRecord, task: TaskRecord, parentThreadId: string, outcome: ThreadOutcome, origin?: WorkOrigin): void {
    deps.deliver(bot, task, parentThreadId, outcome, () => markDelivered(task.threadId, outcome.messageId), origin);
  }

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
      if (record(job.botId, threadId, parentThreadId, outcome, job.origin)) hand(bot, task, parentThreadId, outcome, job.origin);
    }
  }

  function replayUndelivered(): void {
    const rows = db().prepare("SELECT thread_id, message_id, bot_id, parent_thread, ok, result, origin FROM thread_results WHERE delivered_at IS NULL ORDER BY at").all() as Array<{ thread_id: string; message_id: string; bot_id: string; parent_thread: string; ok: number; result: string; origin: string | null }>;
    for (const row of rows) {
      const bot = store.bot(row.bot_id);
      const task = bot && store.taskByThread(row.bot_id, row.thread_id);
      if (!bot || !task || openedOnItself(bot, task) !== row.parent_thread) {
        markDelivered(row.thread_id, row.message_id);
        continue;
      }
      hand(bot, task, row.parent_thread, { messageId: row.message_id, ok: row.ok === 1, result: row.result }, row.origin ? JSON.parse(row.origin) as WorkOrigin : undefined);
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
  setImmediate(() => {
    replayUndelivered();
    settle();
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
