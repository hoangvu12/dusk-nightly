import { useCallback, useSyncExternalStore } from "react";

import { TRACKED_TASKS_FRAME, type TrackedTaskView } from "../../shared/tracked-task-view";
import { listenLiveFrames } from "./live-events";
import { api } from "@/state/store";

export type TrackedTaskGroup = "review" | "started" | "queued" | "closed";

const byBot = new Map<string, readonly TrackedTaskView[]>();
const listeners = new Map<string, Set<() => void>>();

async function load(botId: string): Promise<void> {
  const { tasks } = await api<{ tasks?: TrackedTaskView[] }>(`/api/bots/${encodeURIComponent(botId)}/tracked-tasks`).catch(() => ({ tasks: undefined }));
  if (tasks) byBot.set(botId, tasks);
  for (const listener of listeners.get(botId) ?? []) listener();
}

let unlisten: (() => void) | null = null;

function subscribe(botId: string, listener: () => void): () => void {
  const set = listeners.get(botId) ?? new Set();
  listeners.set(botId, set);
  set.add(listener);
  unlisten ??= listenLiveFrames({
    onFrame: (frame) => {
      const { kind, botId: changed } = frame as { kind: string; botId?: string };
      if (kind === TRACKED_TASKS_FRAME && changed && listeners.has(changed)) void load(changed);
    },
    onMissedFrames: () => { for (const id of listeners.keys()) void load(id); },
  });
  if (set.size === 1) void load(botId);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(botId);
    if (!listeners.size) { unlisten?.(); unlisten = null; }
  };
}

export function groupOf(task: TrackedTaskView): TrackedTaskGroup {
  return task.status === "done" || task.status === "canceled" ? "closed" : task.status;
}

export function matchesTask(task: TrackedTaskView, needle: string): boolean {
  const lower = needle.toLowerCase();
  return task.title.toLowerCase().includes(lower) || task.firstLine.toLowerCase().includes(lower) || task.key.toLowerCase() === lower;
}

export function useTrackedTasks(botId: string): readonly TrackedTaskView[] | undefined {
  const listen = useCallback((listener: () => void) => subscribe(botId, listener), [botId]);
  return useSyncExternalStore(listen, () => byBot.get(botId), () => undefined);
}

export async function actOnTrackedTask(task: TrackedTaskView, action: "finish" | "archive" | "unarchive"): Promise<void> {
  await api(`/api/bots/${encodeURIComponent(task.botId)}/tracked-tasks/${task.key}/${action}`, { method: "POST" });
  await load(task.botId);
}
