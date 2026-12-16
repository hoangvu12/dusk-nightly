import { CircleAlert, CornerDownRight, CornerUpLeft, Eye, Loader2 } from "../icons";
import { childThreads, threadName, threadParent } from "@/lib/child-threads";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { localizedTaskTitle } from "@/lib/task-title";
import { openThread, useStore, type Bot, type Task } from "@/state/store";
import { attentionRowStatus } from "./SidebarBotActivity";

export function ChildThreads({ parentThreadId }: { parentThreadId: string }) {
  const { state, dispatch } = useStore();
  const children = childThreads(state.bots, parentThreadId);
  if (!children.length) return null;
  return (
    <div role="group" data-child-threads={parentThreadId} aria-label={t("threads.children")} className="ml-4 flex flex-col gap-px border-l-[0.5px] border-edge pl-1.5">
      {children.map(({ bot, task }) => {
        const status = attentionRowStatus({ ...task, busy: task.busy || task.subagent?.status === "running", queued: Boolean(state.pendingQueued[task.threadId]?.length) });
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

const SUBAGENT_STATE = {
  running: { Icon: Loader2, iconClass: "animate-spin text-success", key: "threads.subagent.running" },
  done: { Icon: Eye, iconClass: "text-ink-secondary", key: "threads.subagent.done" },
  failed: { Icon: CircleAlert, iconClass: "text-warning", key: "threads.subagent.failed" },
} as const;

export function SubagentReadOnly({ subagent }: { subagent: NonNullable<Task["subagent"]> }) {
  const { Icon, iconClass, key } = SUBAGENT_STATE[subagent.status];
  return (
    <div role="status" data-subagent-footer={subagent.status} className="pointer-events-auto mx-5 mb-4 flex items-center justify-center gap-2 py-2">
      <Icon size={16} aria-hidden="true" className={cn("shrink-0", iconClass)} />
      <p className="min-w-0 text-[13px] text-ink-secondary">{t(key)}</p>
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
