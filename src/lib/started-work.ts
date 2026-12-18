import type { Bot, Task } from "@/state/store";
import type { LocaleKey } from "@/locales";
import { childThreads, threadParent } from "./child-threads";
import { t } from "./i18n";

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
  lastOfParent: boolean;
  openLevels: number[];
}

export interface StartedList<Row> {
  active: Row[];
  finished: Row[];
  running: number;
}

export type StartedWork = StartedList<StartedRow>;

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
  row: Omit<StartedRow, "lastOfParent" | "openLevels">;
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

function rows(branch: Branch, lastOfParent = true, openLevels: number[] = []): StartedRow[] {
  const below = branch.row.depth === 0 || lastOfParent ? openLevels : [...openLevels, branch.row.depth];
  return [{ ...branch.row, lastOfParent, openLevels }, ...branch.children.flatMap((child, index) => rows(child, index === branch.children.length - 1, below))];
}

export function startedWork(bots: readonly Bot[], threadId: string): StartedWork {
  const roots = branches(bots, threadId, 0);
  const active = roots.filter((branch) => branch.urgency !== ENDED).flatMap((branch) => rows(branch));
  return { active, finished: roots.filter((branch) => branch.urgency === ENDED).flatMap((branch) => rows(branch)), running: active.filter((row) => stillRunning(row.state)).length };
}

export type StartedJob = NonNullable<Task["jobs"]>[number];

export function startedJobs(bots: readonly Bot[], threadId: string): StartedList<StartedJob> {
  const jobs = bots.flatMap((bot) => bot.tasks ?? []).find((task) => task.threadId === threadId)?.jobs ?? [];
  const active = jobs.filter((job) => job.state === "running");
  return { active, finished: jobs.filter((job) => job.state === "ended").reverse(), running: active.length };
}

type Waiter = Pick<Bot, "busy" | "activity" | "waitingForTeammates" | "waitingOnStarted">;

const idle = (owner: Waiter) => !owner.busy && owner.activity !== "working" && owner.activity !== "waiting-on-you" && !owner.waitingForTeammates;

function withWaits(bots: Bot[]): Bot[] {
  const tasks = new Map(bots.flatMap((bot) => (bot.tasks ?? []).map((task) => [task.threadId, task] as const)));
  const waiting = new Set<string>();
  for (const task of tasks.values()) {
    if (task.routineRunId || task.archivedAt !== undefined || !stillRunning(ownState(task))) continue;
    for (let above = threadParent(task); above && !waiting.has(above.threadId); above = threadParent(tasks.get(above.threadId) ?? {})) waiting.add(above.threadId);
  }
  const waits = (threadId: string, owner: Waiter) => waiting.has(threadId) && idle(owner);
  const marked = { waitingForTeammates: true, waitingOnStarted: true } as const;
  let changed = false;
  const next = bots.map((bot) => {
    const own = waits(bot.threadId, bot);
    if (!own && !(bot.tasks ?? []).some((task) => waits(task.threadId, task))) return bot;
    changed = true;
    return { ...bot, ...(own ? marked : {}), ...(bot.tasks ? { tasks: bot.tasks.map((task) => waits(task.threadId, task) ? { ...task, ...marked } : task) } : {}) };
  });
  return changed ? next : bots;
}

const waited = new WeakMap<Bot[], Bot[]>();

export function withStartedWorkWaits<S extends { bots: Bot[] }>(state: S): S {
  let bots = waited.get(state.bots);
  if (!bots) waited.set(state.bots, bots = withWaits(state.bots));
  return bots === state.bots ? state : { ...state, bots };
}

export const waitLabel = (owner: Pick<Bot, "waitingOnStarted">, onTeammate: LocaleKey): string => t(owner.waitingOnStarted ? "ambient.status.waiting" : onTeammate);

export function teammatesWorkingLabel(bots: readonly Bot[], bot: Pick<Bot, "threadId" | "waitingOnStarted">): string {
  if (!bot.waitingOnStarted) return t("chat.teammatesWorking");
  const count = startedWork(bots, bot.threadId).running;
  return t(count === 1 ? "startedWork.working.one" : "startedWork.working.many", { count });
}
