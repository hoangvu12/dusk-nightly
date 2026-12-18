import type { WorkerThreadsDeps } from "../remote-threads/worker-threads.ts";
import { hasQueuedSteeredMessages, queuedThreadPosition, queueSteeredMessage } from "../steer-queue.ts";
import type { Store } from "../store.ts";
import { answerableInWords } from "./ask-cards.ts";

export interface WorkerThreadHostDeps {
  store: Pick<Store, "taskByThread" | "messagesFor" | "patchMessage">;
  awaitingAnswer(threadId: string): boolean;
  busy(botId: string, threadId: string): boolean;
  openAsk(threadId: string, requestId: string): boolean;
  answerAsk(botId: string, threadId: string, requestId: string, text: string): Promise<boolean>;
  canSteer(threadId: string): boolean;
  steer(threadId: string, prompt: string): Promise<string>;
  startQueuedTurns(): void;
  stop(botId: string, threadId: string): Promise<void>;
}

export function createWorkerThreadHost(deps: WorkerThreadHostDeps) {
  const { store } = deps;
  const state: WorkerThreadsDeps["state"] = (botId, threadId) => {
    if (store.taskByThread(botId, threadId)?.activity === "waiting-on-you" || deps.awaitingAnswer(threadId)) return "waiting-on-you";
    if (deps.busy(botId, threadId)) return "running";
    return queuedThreadPosition(botId, threadId) !== null || hasQueuedSteeredMessages(botId, threadId) ? "queued" : "idle";
  };
  const workers: Pick<WorkerThreadsDeps, "state" | "answerableQuestion" | "answer" | "steer" | "queue" | "stop"> = {
    state,
    answerableQuestion: (threadId) => {
      const card = store.messagesFor(threadId).findLast((row) => !row.inbox && answerableInWords(row.card) && deps.openAsk(threadId, row.card!.requestId))?.card;
      return card?.requestId ? { requestId: card.requestId, question: card.subtitle || card.title } : undefined;
    },
    answer: async (botId, threadId, requestId, text, by) => {
      if (!(await deps.answerAsk(botId, threadId, requestId, `@${by.name} answered: ${text}`))) return false;
      const row = store.messagesFor(threadId).find((one) => !one.inbox && one.card?.requestId === requestId);
      if (row?.card) store.patchMessage(threadId, row.id, { card: { ...row.card, answered: "answer", answeredText: text, answeredBy: { kind: "bot", name: by.name } } });
      return true;
    },
    steer: async (threadId, prompt) => deps.canSteer(threadId) && (await deps.steer(threadId, prompt)) !== "refused",
    queue: (botId, threadId, text, options) => { queueSteeredMessage(botId, threadId, text, options); deps.startQueuedTurns(); },
    stop: deps.stop,
  };
  return { workers };
}
