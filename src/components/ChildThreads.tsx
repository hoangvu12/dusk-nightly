import { CircleAlert, CornerDownRight, CornerUpLeft, Eye, Loader2 } from "../icons";
import { childThreads, threadName, threadParent } from "@/lib/child-threads";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { localizedTaskTitle } from "@/lib/task-title";
import { Fragment, useEffect } from "react";
import { isEditable } from "@/lib/composer-focus";
import { openThread, useStore, type Bot, type Task } from "@/state/store";
import { useStoreRef } from "@/state/store-ref";
import { attentionRowStatus } from "./SidebarBotActivity";

const LIST_ROW = "gap-1.5 rounded-md px-2 py-1 text-ink-secondary hover:bg-ink/[0.04] hover:text-ink";
const SWITCHER_ICON = 14;
const SWITCHER_INDENT = SWITCHER_ICON + 8;
const SWITCHER_ROW = "min-h-[34px] gap-2 rounded-[10px] text-ink leading-[18px] hover:bg-ink/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus touch:min-h-11";

export interface SwitcherMenu {
  bot: Bot;
  depth?: number;
  onOpened(): void;
}

export function ChildThreads({ parentThreadId, menu }: { parentThreadId: string; menu?: SwitcherMenu }) {
  const { state, dispatch } = useStore();
  const children = childThreads(state.bots, parentThreadId);
  if (!children.length) return null;
  return (
    <div role="group" data-child-threads={parentThreadId} aria-label={t("threads.children")}
      className={cn("flex flex-col", menu ? "gap-0.5" : "ml-4 gap-px border-l-[0.5px] border-edge pl-1.5")}>
      {children.map(({ bot, task }) => {
        const status = attentionRowStatus({ ...task, busy: task.busy || task.subagent?.status === "running", queued: Boolean(state.pendingQueued[task.threadId]?.length) });
        const title = localizedTaskTitle(task.title);
        const current = menu?.bot.id === bot.id && menu.bot.threadId === task.threadId;
        return (
          <Fragment key={task.threadId}>
            <button type="button" data-child-thread={task.threadId} role={menu ? "menuitem" : undefined} aria-current={current ? "true" : undefined}
              onClick={() => { openThread(dispatch, { botId: bot.id, threadId: task.threadId }, state); menu?.onOpened(); }}
              title={t("chat.openThread", { title })}
              style={menu && { paddingInlineStart: 8 + (menu.depth ?? 0) * SWITCHER_INDENT }}
              className={cn("flex min-w-0 items-center text-left text-[13px]", menu ? SWITCHER_ROW : LIST_ROW, current && "bg-ink/[0.05] font-medium")}>
              <CornerDownRight size={menu ? SWITCHER_ICON : 12} aria-hidden="true" className="shrink-0 text-ink-tertiary" />
              <span dir="auto" className="min-w-0 truncate">{title}</span>
              {menu?.bot.id !== bot.id && <span className="min-w-0 shrink truncate font-normal text-ink-tertiary">{bot.name}</span>}
              {menu
                ? <span className="ml-auto flex size-7 shrink-0 items-center justify-center">{status.active && <status.Icon size={12} aria-label={status.label} className={status.colorClass} />}</span>
                : status.active && <status.Icon size={12} aria-label={status.label} className={cn("ml-auto shrink-0", status.colorClass)} />}
            </button>
            <ChildThreads parentThreadId={task.threadId} menu={menu && { ...menu, depth: (menu.depth ?? 0) + 1 }} />
          </Fragment>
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

function ParentThreadLink({ bot }: { bot: Bot }) {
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

function fieldHoldsText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement) || !isEditable(target)) return false;
  return Boolean((target as HTMLInputElement).value ?? target.textContent);
}

function useParentThreadShortcut(bot: Bot) {
  const store = useStoreRef();
  const task = bot.tasks?.find((candidate) => candidate.threadId === bot.threadId);
  const parent = task && threadParent(task);
  const botId = parent?.botId, threadId = parent?.threadId;
  useEffect(() => {
    if (!botId || !threadId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (fieldHoldsText(event.target)) return;
      event.preventDefault();
      openThread(store.dispatch, { botId, threadId }, store.state());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [botId, threadId, store]);
}

export function ParentThread({ bot, drawLink }: { bot: Bot; drawLink: boolean }) {
  useParentThreadShortcut(bot);
  return drawLink ? <ParentThreadLink bot={bot} /> : null;
}
