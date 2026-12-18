import type { Bot, Task } from "@/state/store";
import { childThreads, threadParent } from "./child-threads";

export type StartedState = "working" | "waiting" | "needs-you" | "done" | "failed";

export interface StartedRow {
  botId: string;
  botName: string;
  threadId: string;
  title: string;
  kind: "subagent" | "thread";
  state: StartedState;
  depth: number;
  since: number;
}

export interface StartedWork {
  active: StartedRow[];
  finished: StartedRow[];
  running: number;
}

export const stillRunning = (state: StartedState): boolean => state !== "done" && state !== "failed";

function ownState(task: Task): StartedState {
  if (task.subagent) return task.subagent.status === "running" ? "working" : task.subagent.status;
  if (task.activity === "waiting-on-you") return "needs-you";
  if (task.busy || task.activity === "working") return "working";
  return task.waitingForTeammates ? "waiting" : "done";
}

const NEEDS_YOU = 0, RUNNING = 1, ENDED = 2;
const urgency = (state: StartedState) => state === "needs-you" ? NEEDS_YOU : stillRunning(state) ? RUNNING : ENDED;

interface Branch {
  row: StartedRow;
  createdAt: number;
  urgency: number;
  children: Branch[];
}

function branches(bots: readonly Bot[], threadId: string, depth: number): Branch[] {
  return childThreads(bots, threadId).map(({ bot, task }): Branch => {
    const children = branches(bots, task.threadId, depth + 1);
    const own = ownState(task);
    const state = own === "done" && children.some((child) => child.urgency !== ENDED) ? "waiting" : own;
    return {
      row: {
        botId: bot.id, botName: bot.name, threadId: task.threadId, title: task.title, kind: task.subagent ? "subagent" : "thread", state, depth,
        since: state === "working" && task.turnStartedAt ? task.turnStartedAt : task.createdAt,
      },
      createdAt: task.createdAt,
      urgency: Math.min(urgency(state), ...children.map((child) => child.urgency)),
      children,
    };
  }).sort((a, b) => a.urgency - b.urgency || (a.urgency === ENDED ? b.createdAt - a.createdAt : a.createdAt - b.createdAt));
}

const rows = (branch: Branch): StartedRow[] => [branch.row, ...branch.children.flatMap(rows)];

export function startedWork(bots: readonly Bot[], threadId: string): StartedWork {
  const roots = branches(bots, threadId, 0);
  const active = roots.filter((branch) => branch.urgency !== ENDED).flatMap(rows);
  return { active, finished: roots.filter((branch) => branch.urgency === ENDED).flatMap(rows), running: active.filter((row) => stillRunning(row.state)).length };
}

const idle = (owner: Pick<Bot, "busy" | "activity" | "waitingForTeammates">) =>
  !owner.busy && owner.activity !== "working" && owner.activity !== "waiting-on-you" && !owner.waitingForTeammates;

function withWaits(bots: Bot[]): Bot[] {
  const tasks = new Map(bots.flatMap((bot) => (bot.tasks ?? []).map((task) => [task.threadId, task] as const)));
  const waiting = new Set<string>();
  for (const task of tasks.values()) {
    if (task.routineRunId || task.archivedAt !== undefined || !stillRunning(ownState(task))) continue;
    for (let above = threadParent(task); above && !waiting.has(above.threadId); above = threadParent(tasks.get(above.threadId) ?? {})) waiting.add(above.threadId);
  }
  if (!waiting.size) return bots;
  let changed = false;
  const next = bots.map((bot) => {
    const waits = (bot.tasks ?? []).some((task) => waiting.has(task.threadId) && idle(task)) || (waiting.has(bot.threadId) && idle(bot));
    if (!waits) return bot;
    changed = true;
    return {
      ...bot,
      ...(waiting.has(bot.threadId) && idle(bot) ? { waitingForTeammates: true } : {}),
      ...(bot.tasks ? { tasks: bot.tasks.map((task) => waiting.has(task.threadId) && idle(task) ? { ...task, waitingForTeammates: true } : task) } : {}),
    };
  });
  return changed ? next : bots;
}

const waited = new WeakMap<Bot[], Bot[]>();

export function withStartedWorkWaits<S extends { bots: Bot[] }>(state: S): S {
  let bots = waited.get(state.bots);
  if (!bots) waited.set(state.bots, bots = withWaits(state.bots));
  return bots === state.bots ? state : { ...state, bots };
}
