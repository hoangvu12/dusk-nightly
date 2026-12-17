export interface WorkerBatchesDeps {
  runningOrQueued(workerThreadId: string): boolean;
  startQueuedTurns(): void;
  onChange(listener: () => void): void;
  maxHoldMs: number;
}

interface Batch {
  workers: Set<string>;
  held: Array<() => void>;
  timer?: ReturnType<typeof setTimeout>;
}

export function createWorkerBatches(deps: WorkerBatchesDeps) {
  const batches = new Map<string, Batch>();
  const batchOf = (workerThreadId: string) => [...batches.values()].find((batch) => batch.workers.has(workerThreadId));

  function release(key: string, batch: Batch): void {
    clearTimeout(batch.timer);
    batch.timer = undefined;
    const held = batch.held.splice(0);
    if (!batch.workers.size) batches.delete(key);
    for (const enqueueResult of held) enqueueResult();
    if (held.length) deps.startQueuedTurns();
  }

  const keyOf = (batch: Batch) => [...batches].find(([, one]) => one === batch)![0];

  let checking = false;
  deps.onChange(() => {
    if (checking || ![...batches.values()].some((batch) => batch.held.length)) return;
    checking = true;
    setImmediate(() => {
      checking = false;
      for (const [key, batch] of batches) if (batch.held.length && ![...batch.workers].some(deps.runningOrQueued)) release(key, batch);
    });
  });

  return {
    started(parentThreadId: string, turn: string, workerThreadId: string): void {
      const key = `${parentThreadId}\n${turn}`;
      const batch = batches.get(key) ?? { workers: new Set<string>(), held: [] };
      batch.workers.add(workerThreadId);
      batches.set(key, batch);
    },

    deliver(workerThreadId: string, ok: boolean, enqueueResult: () => void): void {
      const batch = batchOf(workerThreadId);
      if (!batch) {
        enqueueResult();
        deps.startQueuedTurns();
        return;
      }
      batch.workers.delete(workerThreadId);
      batch.held.push(enqueueResult);
      if (!ok || !batch.workers.size) return release(keyOf(batch), batch);
      batch.timer ??= setTimeout(() => release(keyOf(batch), batch), deps.maxHoldMs);
      batch.timer.unref?.();
    },

    stopped(workerThreadId: string): void {
      const batch = batchOf(workerThreadId);
      if (!batch) return;
      batch.workers.delete(workerThreadId);
      release(keyOf(batch), batch);
    },
  };
}

export type WorkerBatches = ReturnType<typeof createWorkerBatches>;
