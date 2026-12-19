import { pendingFor, setTrackedState, taskForWorker, type TrackedStatus } from "../tracked-tasks.ts";

export interface TrackedTaskLifecycleDeps {
  workerLive(botId: string, threadId: string): boolean;
  resultOwed(botId: string, threadId: string): boolean;
  changed(botId: string): void;
}

export function createTrackedTaskLifecycle(deps: TrackedTaskLifecycleDeps) {
  const set = (botId: string, key: string, status: TrackedStatus, pending: "returned" | null, worker?: { thread: string; attempt: boolean }): void => {
    if (setTrackedState(botId, key, status, pending, worker)) deps.changed(botId);
  };

  return {
    launched(botId: string, key: string, workerThread: string): void {
      set(botId, key, "started", null, { thread: workerThread, attempt: true });
    },

    messaged(workerThread: string): void {
      const bound = taskForWorker(workerThread);
      if (bound) set(bound.botId, bound.task.key, "started", null, { thread: workerThread, attempt: true });
    },

    returned(workerThread: string): void {
      const bound = taskForWorker(workerThread);
      if (bound?.task.status === "started") set(bound.botId, bound.task.key, "started", "returned");
    },

    stopped(workerThread: string): void {
      const bound = taskForWorker(workerThread);
      if (bound && bound.task.status !== "done" && bound.task.status !== "canceled") set(bound.botId, bound.task.key, "canceled", null);
    },

    turnEnded(botId: string, threadId: string): void {
      for (const pending of pendingFor(botId, threadId)) {
        if (pending.workerThread && deps.workerLive(botId, pending.workerThread)) continue;
        if (pending.pending === "created") set(botId, pending.key, pending.prior ?? "queued", null);
        else if (!deps.resultOwed(botId, threadId)) set(botId, pending.key, "review", null);
      }
    },
  };
}

export type TrackedTaskLifecycle = ReturnType<typeof createTrackedTaskLifecycle>;
