// The workers a turn starts (threads here or on other Devices) report back together: a result waits while another worker
// that turn started still runs, so the bot resumes once with all of them. A failed or stopped worker, or one no longer
// running without a result (waiting on the person, closed), lets what waits go at once, and nothing waits past `holdMs`.

export interface WorkerBatchesDeps {
  /** Running or in line to run, not waiting on the person. */
  live(workerThreadId: string): boolean;
  /** Starts the turns the queued results wait for. */
  drain(): void;
  onChange(listener: () => void): void;
  holdMs: number;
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
    for (const queue of held) queue();
    if (held.length) deps.drain();
  }

  const keyOf = (batch: Batch) => [...batches].find(([, one]) => one === batch)![0];

  let checking = false;
  deps.onChange(() => {
    if (checking || ![...batches.values()].some((batch) => batch.held.length)) return;
    checking = true;
    setImmediate(() => {
      checking = false;
      for (const [key, batch] of batches) if (batch.held.length && ![...batch.workers].some(deps.live)) release(key, batch);
    });
  });

  return {
    started(parentThreadId: string, turn: string, workerThreadId: string): void {
      const key = `${parentThreadId}\n${turn}`;
      const batch = batches.get(key) ?? { workers: new Set<string>(), held: [] };
      batch.workers.add(workerThreadId);
      batches.set(key, batch);
    },

    /** `queue` puts the worker's result in its parent's queue; it runs now, or once the rest of its batch is in. */
    deliver(workerThreadId: string, ok: boolean, queue: () => void): void {
      const batch = batchOf(workerThreadId);
      if (!batch) {
        queue();
        deps.drain();
        return;
      }
      batch.workers.delete(workerThreadId);
      batch.held.push(queue);
      if (!ok || !batch.workers.size) return release(keyOf(batch), batch);
      batch.timer ??= setTimeout(() => release(keyOf(batch), batch), deps.holdMs);
      batch.timer.unref?.();
    },

    /** The worker was stopped: what its batch holds goes now, and its own result when it comes. */
    stopped(workerThreadId: string): void {
      const batch = batchOf(workerThreadId);
      if (!batch) return;
      batch.workers.delete(workerThreadId);
      release(keyOf(batch), batch);
    },
  };
}

export type WorkerBatches = ReturnType<typeof createWorkerBatches>;
