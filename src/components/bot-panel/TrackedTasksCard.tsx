import { useState } from "react";
import { Archive, Search } from "../../icons";

import type { TrackedTaskView } from "../../../shared/tracked-task-view";
import { CONVERSATION_SEARCH_FROM } from "@/lib/bot-conversations";
import { t } from "@/lib/i18n";
import { actOnTrackedTask, groupOf, matchesTask, type TrackedTaskGroup, useTrackedTasks } from "@/lib/tracked-tasks";
import { usePhoneLayout } from "@/lib/use-media-query";
import { useStore, type Bot } from "@/state/store";
import { openBotThread } from "@/state/thread-navigation";
import { Toast } from "../ui/Toast";
import { buttonCls, Card, LabelAction, RowIconButton } from "./rows";
import { threadUpdatedLabel, useRelativeNow } from "../SidebarThreadRow";

const OPEN_GROUPS: readonly TrackedTaskGroup[] = ["review", "started", "queued"];

const STATUS_KEY = {
  queued: "botPanel.tasks.queued",
  started: "botPanel.tasks.started",
  review: "botPanel.tasks.review",
  done: "botPanel.tasks.done",
  canceled: "botPanel.tasks.canceled",
} as const;

function TaskRow({ task, now, onOpen, onArchive }: { task: TrackedTaskView; now: number; onOpen(threadId: string): void; onArchive(task: TrackedTaskView): void }) {
  const [busy, setBusy] = useState(false);
  const act = (action: "finish" | "archive") => {
    setBusy(true);
    void actOnTrackedTask(task, action).then(() => { if (action === "archive") onArchive(task); }).finally(() => setBusy(false));
  };
  const closed = groupOf(task) === "closed";
  return (
    <div role="listitem" data-tracked-task={task.key} className="flex min-h-[38px] items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-ink/[0.035]">
      <button type="button" onClick={() => onOpen(task.workerThreadId ?? task.originThreadId)} title={task.title}
        className="min-w-0 flex-1 cursor-pointer rounded-md text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
        <span dir="auto" className="block truncate text-[13px] leading-[18px] text-ink">{task.title}</span>
        <span dir="auto" className="block truncate text-[12px] leading-[16px] text-ink-tertiary">{task.firstLine || threadUpdatedLabel(task.updatedAt, now)}</span>
      </button>
      <span className="shrink-0 whitespace-nowrap text-[12px] leading-[16px] text-ink-secondary">{t(STATUS_KEY[task.status])}</span>
      {task.status === "review" && <button type="button" disabled={busy} onClick={() => act("finish")} className={buttonCls}>{t("botPanel.tasks.finish")}</button>}
      {closed && <RowIconButton icon={Archive} label={t("botPanel.tasks.archive")} disabled={busy} onClick={() => act("archive")} />}
    </div>
  );
}

export function TrackedTasksCard({ bot }: { bot: Bot }) {
  const { dispatch } = useStore();
  const phone = usePhoneLayout();
  const now = useRelativeNow();
  const tasks = useTrackedTasks(bot.id);
  const [showClosed, setShowClosed] = useState(false);
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState<TrackedTaskView | null>(null);
  const shown = (tasks ?? []).filter((task) => !task.archived);
  if (!shown.length && !archived) return null;
  const needle = shown.length >= CONVERSATION_SEARCH_FROM ? query.trim() : "";
  const matching = needle ? shown.filter((task) => matchesTask(task, needle)) : shown;
  const closed = matching.filter((task) => groupOf(task) === "closed");
  const listed = [...OPEN_GROUPS.flatMap((group) => matching.filter((task) => groupOf(task) === group)), ...(showClosed || needle ? closed : [])];
  const open = (threadId: string) => {
    if (threadId !== bot.threadId) openBotThread(dispatch, bot, threadId);
    if (phone) dispatch({ type: "toggleSettings", open: false });
  };
  return (
    <Card
      label={t("botPanel.tasks.title")}
      anchor="tracked-tasks"
      action={closed.length && !needle ? (
        <LabelAction data-panel-action="tracked-tasks-closed" onClick={() => setShowClosed((value) => !value)}>
          {showClosed ? t("botPanel.tasks.hideClosed") : t("botPanel.tasks.showClosed", { count: closed.length })}
        </LabelAction>
      ) : undefined}
    >
      {shown.length >= CONVERSATION_SEARCH_FROM && (
        <label className="mb-1 flex h-8 shrink-0 items-center gap-2 border-b-[0.5px] border-edge px-2 text-ink-tertiary focus-within:border-focus focus-within:text-ink-secondary touch:h-10">
          <Search size={14} aria-hidden="true" className="shrink-0" />
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("botPanel.tasks.search")}
            aria-label={t("botPanel.tasks.search")}
            className="h-full w-full min-w-0 appearance-none bg-transparent text-[13px] leading-[18px] text-ink placeholder:text-ink-tertiary focus-visible:outline-none [&::-webkit-search-cancel-button]:appearance-none" />
        </label>
      )}
      {needle && !listed.length && <p className="px-2 py-2 text-[13px] text-ink-secondary">{t("botPanel.ui.taskNoMatch", { query: needle })}</p>}
      <div role="list" aria-label={t("botPanel.tasks.title")} className="flex flex-col gap-0.5">
        {listed.map((task) => <TaskRow key={task.key} task={task} now={now} onOpen={open} onArchive={setArchived} />)}
      </div>
      {archived && (
        <Toast text={t("botPanel.tasks.archived", { title: archived.title })} onDone={() => setArchived(null)}
          action={{ label: t("botPanel.tasks.undo"), onClick: () => { void actOnTrackedTask(archived, "unarchive"); setArchived(null); } }} />
      )}
    </Card>
  );
}
