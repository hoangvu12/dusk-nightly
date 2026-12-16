import { CornerDownRight, CornerUpLeft } from "../icons";
import { childThreads, threadName, threadParent } from "@/lib/child-threads";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { localizedTaskTitle } from "@/lib/task-title";
import { openThread, useStore, type Bot } from "@/state/store";
import { attentionRowStatus } from "./SidebarBotActivity";

export function ChildThreads({ parentThreadId }: { parentThreadId: string }) {
  const { state, dispatch } = useStore();
  const children = childThreads(state.bots, parentThreadId);
  if (!children.length) return null;
  return (
    <div role="group" data-child-threads={parentThreadId} aria-label={t("threads.children")} className="ml-4 flex flex-col gap-px border-l-[0.5px] border-edge pl-1.5">
      {children.map(({ bot, task }) => {
        const status = attentionRowStatus({ ...task, queued: Boolean(state.pendingQueued[task.threadId]?.length) });
        const title = localizedTaskTitle(task.title);
        return (
          <button key={task.threadId} type="button" data-child-thread={task.threadId}
            onClick={() => openThread(dispatch, { botId: bot.id, threadId: task.threadId }, state)}
            title={t("chat.openThread", { title })}
            className="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-[13px] text-ink-secondary hover:bg-ink/[0.04] hover:text-ink">
            <CornerDownRight size={12} aria-hidden="true" className="shrink-0 text-ink-tertiary" />
            <span dir="auto" className="min-w-0 truncate">{title}</span>
            <span className="min-w-0 shrink truncate text-ink-tertiary">{bot.name}</span>
            {status.active && <status.Icon size={12} aria-label={status.label} className={cn("ml-auto shrink-0", status.colorClass)} />}
          </button>
        );
      })}
    </div>
  );
}

export function ParentThreadLink({ bot }: { bot: Bot }) {
  const { state, dispatch } = useStore();
  const task = bot.tasks?.find((candidate) => candidate.threadId === bot.threadId);
  const parent = task && threadParent(task);
  if (!parent) return null;
  const title = threadName(state.bots, state.groups, parent.threadId);
  const label = title ? t("threads.parent", { title: localizedTaskTitle(title) }) : t("threads.parentUnknown");
  return (
    <button type="button" data-parent-thread={parent.threadId} onClick={() => openThread(dispatch, parent, state)} title={label}
      className="flex min-w-0 shrink items-center gap-1 rounded-full px-2 py-1 text-[12px] text-ink-secondary hover:bg-ink/[0.05] hover:text-ink">
      <CornerUpLeft size={12} aria-hidden="true" className="shrink-0" />
      <span dir="auto" className="min-w-0 truncate">{label}</span>
    </button>
  );
}
