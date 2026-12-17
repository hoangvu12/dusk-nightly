import type { Bot, Group, Task } from "@/state/store";

export interface ThreadAddress {
  botId: string;
  threadId: string;
}

export function threadParent(task: Pick<Task, "parent" | "openedBy">): ThreadAddress | undefined {
  if (task.parent) return task.parent;
  const opener = task.openedBy;
  return opener?.threadId ? { botId: opener.botId, threadId: opener.threadId } : undefined;
}

export interface ChildThread {
  bot: Bot;
  task: Task;
}

export function childThreads(bots: readonly Bot[], parentThreadId: string): ChildThread[] {
  return bots.flatMap((bot) => (bot.tasks ?? [])
    .filter((task) => !task.routineRunId && task.archivedAt === undefined && threadParent(task)?.threadId === parentThreadId)
    .map((task) => ({ bot, task })))
    .sort((a, b) => a.task.createdAt - b.task.createdAt);
}

export function descendantThreadIds(bots: readonly Bot[], threadId: string): string[] {
  return childThreads(bots, threadId).flatMap(({ task }) => [task.threadId, ...descendantThreadIds(bots, task.threadId)]);
}

export function hasChildThreads(bots: readonly Bot[], threadIds: readonly string[]): boolean {
  return threadIds.some((threadId) => childThreads(bots, threadId).length > 0);
}

const holds = (owner: { threadId: string; tasks?: ReadonlyArray<{ threadId: string }> }, threadId: string) =>
  owner.threadId === threadId || (owner.tasks ?? []).some((task) => task.threadId === threadId);

const threadParentOf = (task: Task | undefined) => task && threadParent(task);

export interface ThreadAncestor {
  address: ThreadAddress;
  title?: string;
  ownerBot?: Bot;
}

export function threadPathAbove(bots: readonly Bot[], groups: readonly Group[], threadId: string): ThreadAncestor[] {
  const tasks = new Map(bots.flatMap((bot) => (bot.tasks ?? []).map((task) => [task.threadId, task] as const)));
  const path: ThreadAncestor[] = [];
  for (let address = threadParentOf(tasks.get(threadId)); address; address = threadParentOf(tasks.get(address.threadId))) {
    const { threadId: above } = address;
    const ownerBot = groups.some((group) => holds(group, above)) ? undefined : bots.find((bot) => holds(bot, above));
    path.unshift({ address, title: threadName(bots, groups, above), ownerBot });
  }
  return path;
}

export function threadName(bots: readonly Bot[], groups: readonly Group[], threadId: string): string | undefined {
  const room = groups.find((group) => holds(group, threadId));
  if (room) return room.name;
  return bots.flatMap((bot) => bot.tasks ?? []).find((task) => task.threadId === threadId)?.title;
}
