import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CheckCircle2, ChevronDown, ChevronUp, CircleAlert, Clock3, Loader2, Split, Square, SquareTerminal, type GlyphIcon } from "../icons";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { BENCHO, DURATION, EASE_OUT, SPRING_SETTLE } from "@/lib/motion-presets";
import { pacedOut, pacedSeconds, pacedSpring } from "@/lib/motion-speed";
import { startedJobs, startedWork, stillRunning, type StartedJob, type StartedList, type StartedRow, type StartedState } from "@/lib/started-work";
import { localizedTaskTitle } from "@/lib/task-title";
import { formatElapsed } from "@/lib/working-time";
import { openThread, useStore } from "@/state/store";
import { RollingText } from "./ui/RollingText";
import { SegmentedTabs } from "./ui/SegmentedTabs";
import { MotionDiv, useMotionReduced } from "./ui/SheetMotion";

type Tab = "agents" | "jobs";

const openTab = new Map<string, Tab>();
const cardMounted = new Set<string>();
const cardDrawn = new Set<string>();
const watchers = new Set<() => void>();
const watch = (changed: () => void) => {
  watchers.add(changed);
  return () => { watchers.delete(changed); };
};
const told = () => { for (const changed of watchers) changed(); };

function open(threadId: string, tab: Tab | null) {
  if ((openTab.get(threadId) ?? null) === tab) return;
  if (tab) openTab.set(threadId, tab); else openTab.delete(threadId);
  told();
}

function mark(threads: Set<string>, threadId: string, on: boolean) {
  if (threads.has(threadId) === on) return;
  if (on) threads.add(threadId); else threads.delete(threadId);
  told();
}

const useMarked = (threads: Set<string>, threadId: string) => useSyncExternalStore(watch, () => threads.has(threadId), () => false);

export const useStartedWorkJoined = (threadId: string): boolean => useMarked(cardDrawn, threadId);

const TABS: Record<Tab, { Icon: GlyphIcon; title: () => string }> = {
  agents: { Icon: Split, title: () => t("startedWork.title") },
  jobs: { Icon: SquareTerminal, title: () => t("startedWork.running") },
};

function usePanel(threadId: string) {
  const { state } = useStore();
  const opened = useSyncExternalStore(watch, () => openTab.get(threadId) ?? null, () => null);
  return useMemo(() => {
    const agents = startedWork(state.bots, threadId), jobs = startedJobs(state.bots, threadId);
    const tabs: Tab[] = [...(agents.running ? ["agents" as const] : []), ...(jobs.running ? ["jobs" as const] : [])];
    const tab = opened && tabs.includes(opened) ? opened : tabs[0];
    return { agents, jobs, tabs, tab, running: { agents: agents.running, jobs: jobs.running }, shown: opened !== null && tab !== undefined };
  }, [state.bots, threadId, opened]);
}

function useSize<T extends HTMLElement>(side: "offsetWidth" | "offsetHeight") {
  const [node, ref] = useState<T | null>(null);
  const [size, setSize] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!node) return;
    setSize(node[side]);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setSize(node[side]));
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, side]);
  return [ref, size] as const;
}

function useSecondsClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function useMotion() {
  const reduced = useMotionReduced();
  return useMemo(() => {
    const ease = pacedOut(EASE_OUT);
    const fade = { duration: pacedSeconds(BENCHO.dur.fast), ease };
    const leave = { duration: pacedSeconds(DURATION.fast), ease };
    return {
      travel: (distance: number) => reduced ? 0 : distance,
      fold: reduced ? { duration: 0, opacity: fade } : { duration: pacedSeconds(BENCHO.dur.base), ease, opacity: fade },
      row: reduced ? fade : { duration: pacedSeconds(BENCHO.dur.base), ease },
      glide: reduced ? null : pacedSpring(SPRING_SETTLE),
      leave,
    };
  }, [reduced]);
}

const STATE: Record<StartedState, { Icon: GlyphIcon; iconClass: string; label: () => string }> = {
  working: { Icon: Loader2, iconClass: "animate-spin text-success", label: () => t("ambient.status.working") },
  waiting: { Icon: Clock3, iconClass: "text-ink-secondary", label: () => t("ambient.status.waiting") },
  "needs-you": { Icon: CircleAlert, iconClass: "text-warning", label: () => t("ambient.status.needsYou") },
  done: { Icon: CheckCircle2, iconClass: "text-ink-tertiary", label: () => t("common.done") },
  failed: { Icon: CircleAlert, iconClass: "text-ink-tertiary", label: () => t("ambient.status.error") },
};

const ICON = 14;
const ICON_SLOT = "flex size-4 shrink-0 items-center justify-center";
const ROW_INSET = 8;
const NEST_STEP = 24;
const TRUNK = ROW_INSET + 8;
const ELBOW_REACH = NEST_STEP - 8 - 4;
const BRANCH_LINE = "pointer-events-none absolute border-edge";
const LINE = "flex min-h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-focus touch:min-h-11";
const ROW = "relative flex min-w-0 items-center rounded-lg pr-1";
const TRAILING_SLOT = "flex size-7 shrink-0 items-center justify-center";
const QUIET_BUTTON = "rounded-lg text-ink-secondary outline-none hover:bg-ink/[0.06] hover:text-ink focus-visible:ring-2 focus-visible:ring-focus";
const TIME = "shrink-0 px-1 text-[12px] tabular-nums";

function BranchLines({ row }: { row: StartedRow }) {
  if (!row.depth) return null;
  const trunk = (level: number) => TRUNK + (level - 1) * NEST_STEP;
  return <>
    {row.openLevels.map((level) => <span key={level} aria-hidden="true" className={cn(BRANCH_LINE, "inset-y-0 border-s-[0.5px]")} style={{ insetInlineStart: trunk(level) }} />)}
    <span aria-hidden="true" className={cn(BRANCH_LINE, "top-0 h-1/2 rounded-es-md border-b-[0.5px] border-s-[0.5px]")} style={{ insetInlineStart: trunk(row.depth), width: ELBOW_REACH }} />
    {!row.lastOfParent && <span aria-hidden="true" className={cn(BRANCH_LINE, "inset-y-0 border-s-[0.5px]")} style={{ insetInlineStart: trunk(row.depth) }} />}
  </>;
}

function AgentRow({ row, parentBotId, now }: { row: StartedRow; parentBotId: string | undefined; now: number }) {
  const { state, dispatch } = useStore();
  const { Icon, iconClass, label } = STATE[row.state];
  const title = localizedTaskTitle(row.title);
  const running = stillRunning(row.state);
  const said = row.state === "needs-you" || row.state === "failed" ? label() : running ? formatElapsed(now - row.since) : null;
  return (
    <div data-started-row={row.threadId} data-state={row.state} data-depth={row.depth} className={cn(ROW, "hover:bg-ink/[0.04]")} style={{ paddingInlineStart: row.depth * NEST_STEP }}>
      <BranchLines row={row} />
      <button type="button" title={t("chat.openThread", { title })} onClick={() => openThread(dispatch, { botId: row.botId, threadId: row.threadId }, state)}
        className={cn(LINE, "flex-1", running ? "text-ink" : "text-ink-tertiary")}>
        <span className={ICON_SLOT}><Icon size={ICON} aria-label={label()} className={iconClass} /></span>
        <span dir="auto" className="min-w-0 truncate">{title}</span>
        {row.botId !== parentBotId && <span className="min-w-0 shrink-[2] truncate text-ink-tertiary">{row.botName}</span>}
      </button>
      {said && <span className={cn(TIME, row.state === "needs-you" ? "font-medium text-warning" : "text-ink-tertiary")}>{said}</span>}
      {row.kind === "thread" && running
        ? <button type="button" aria-label={t("ambient.stop", { name: title })} title={t("chat.stop")} onClick={() => dispatch({ type: "interrupt", botId: row.botId, threadId: row.threadId })}
            className={cn(TRAILING_SLOT, QUIET_BUTTON)}>
            <Square size={12} fill="currentColor" aria-hidden="true" />
          </button>
        : <span aria-hidden="true" className={TRAILING_SLOT} />}
    </div>
  );
}

function JobRow({ job, now }: { job: StartedJob; now: number }) {
  const running = job.state === "running";
  return (
    <div data-started-job={job.id} data-state={job.state} className={ROW}>
      <span className={cn(LINE, "flex-1", running ? "text-ink" : "text-ink-tertiary")}>
        <span className={ICON_SLOT}><SquareTerminal size={ICON} aria-hidden="true" className={running ? "text-ink-secondary" : undefined} /></span>
        <span dir="auto" className="min-w-0 truncate" title={job.label}>{job.label}</span>
      </span>
      {running && <span className={cn(TIME, "text-ink-tertiary")}>{formatElapsed(now - job.startedAt)}</span>}
      <span aria-hidden="true" className={TRAILING_SLOT} />
    </div>
  );
}

function Rows<Row>({ list, keyOf, children }: { list: StartedList<Row>; keyOf: (row: Row) => string; children: (row: Row) => ReactNode }) {
  const played = useMotion();
  const [finishedOpen, setFinishedOpen] = useState(false);
  const [listRef, listHeight] = useSize<HTMLDivElement>("offsetHeight");
  const listed = [
    ...list.active.map((row) => ({ key: keyOf(row), row })),
    ...(list.finished.length ? [{ key: "finished", row: null }] : []),
    ...(finishedOpen ? list.finished.map((row) => ({ key: keyOf(row), row })) : []),
  ];
  return (
    <MotionDiv initial={false} animate={{ height: listHeight ?? "auto" }} transition={played.fold} className="scroll-fade-list max-h-[min(20rem,40dvh)] overflow-y-auto overscroll-contain">
      <div ref={listRef} role="list" className="relative flex flex-col">
        <AnimatePresence initial={false} mode="popLayout">
          {listed.map(({ key, row }) => (
            <motion.div key={key} role="listitem" layout="position"
              initial={{ opacity: 0, y: played.travel(-4) }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: played.leave }} transition={played.row}>
              {row ? children(row) : (
                <button type="button" data-started-finished="" aria-expanded={finishedOpen} onClick={() => setFinishedOpen((shown) => !shown)}
                  className={cn(LINE, "pr-1 text-ink-tertiary hover:bg-ink/[0.04]")}>
                  <span className={ICON_SLOT}><CheckCircle2 size={ICON} aria-hidden="true" /></span>
                  <RollingText text={t("startedWork.finished", { count: list.finished.length })} />
                  <span aria-hidden="true" className={cn(TRAILING_SLOT, "ml-auto")}>
                    <ChevronDown size={12} className={cn("transition-transform duration-150 motion-reduce:transition-none", finishedOpen && "rotate-180")} />
                  </span>
                </button>
              )}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </MotionDiv>
  );
}

function TabLabel({ tab, running, named = true }: { tab: Tab; running: number; named?: boolean }) {
  const { Icon, title } = TABS[tab];
  return <span data-started-tab={tab} className="flex items-center gap-1.5">
    <span className={ICON_SLOT}><Icon size={ICON} aria-label={named ? undefined : title()} className="text-ink-secondary" /></span>
    {named && <span className="font-medium text-ink">{title()}</span>}
    <RollingText text={String(running)} className={cn("font-medium", named ? "text-ink-secondary" : "text-ink")} />
  </span>;
}

function Card({ panel, threadId, botId }: { panel: ReturnType<typeof usePanel>; threadId: string; botId: string | undefined }) {
  const played = useMotion();
  const now = useSecondsClock();
  const fold = () => open(threadId, null);
  const tab = panel.tab ?? "agents";
  return (
    <div className="p-1.5">
      {panel.tabs.length > 1 ? (
        <div className="flex min-h-8 items-center gap-2 px-1 touch:min-h-11">
          <SegmentedTabs tabs={panel.tabs.map((value) => ({ value, label: <TabLabel tab={value} running={panel.running[value]} /> }))}
            value={tab} onChange={(next) => open(threadId, next)} label={t("startedWork.title")} slide={played.glide} />
          <button type="button" data-started-fold="" aria-label={t("chat.showLess")} onClick={fold} className={cn(TRAILING_SLOT, QUIET_BUTTON, "ml-auto text-ink-tertiary")}><ChevronDown size={ICON} aria-hidden="true" /></button>
        </div>
      ) : (
        <button type="button" data-started-fold="" aria-expanded="true" onClick={fold} className={cn(LINE, "pr-1 hover:bg-ink/[0.04]")}>
          <TabLabel tab={tab} running={panel.running[tab]} />
          <span aria-hidden="true" className={cn(TRAILING_SLOT, "ml-auto text-ink-tertiary")}><ChevronDown size={ICON} /></span>
        </button>
      )}
      {tab === "agents"
        ? <Rows key="agents" list={panel.agents} keyOf={(row) => row.threadId}>{(row) => <AgentRow row={row} parentBotId={botId} now={now} />}</Rows>
        : <Rows key="jobs" list={panel.jobs} keyOf={(job) => job.id}>{(job) => <JobRow job={job} now={now} />}</Rows>}
    </div>
  );
}

const JOINED = "rounded-t-[22px] border-ink/[0.12] group-has-[.composer-pill:hover]/dock:border-ink/[0.24] group-has-[.composer-pill:focus-within]/dock:border-ink/[0.24]";
const TUCKED = "mx-3 -mb-3 rounded-t-2xl border-ink/10 pb-3";

export function StartedWorkCard({ threadId, botId, joined }: { threadId: string; botId: string | undefined; joined: boolean }) {
  const panel = usePanel(threadId);
  const played = useMotion();
  const none = panel.tabs.length === 0;
  useEffect(() => {
    if (none) open(threadId, null);
  }, [none, threadId]);
  useEffect(() => {
    mark(cardMounted, threadId, true);
    return () => { mark(cardMounted, threadId, false); mark(cardDrawn, threadId, false); };
  }, [threadId]);
  useLayoutEffect(() => {
    if (panel.shown && joined) mark(cardDrawn, threadId, true);
  }, [panel.shown, joined, threadId]);
  return (
    <AnimatePresence initial={false} onExitComplete={() => mark(cardDrawn, threadId, false)}>
      {panel.shown && (
        <MotionDiv key="card" data-started-work="" role="region" aria-label={t("startedWork.title")}
          initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={played.fold}
          className={cn("relative z-[1] overflow-hidden border-[0.5px] border-b-0 bg-composer", joined ? JOINED : TUCKED)}>
          <Card panel={panel} threadId={threadId} botId={botId} />
        </MotionDiv>
      )}
    </AnimatePresence>
  );
}

const PAIR_GAP = 8;
const JUMP_WIDTH = 32;
const PILL_PART = "flex h-7 items-center rounded-full outline-none hover:bg-ink/[0.06] focus-visible:ring-2 focus-visible:ring-focus";

export function StartedWorkPill({ threadId, jump, jumpShown }: { threadId: string; jump: ReactNode; jumpShown: boolean }) {
  const panel = usePanel(threadId);
  const played = useMotion();
  const [pillRef, pillWidth] = useSize<HTMLDivElement>("offsetWidth");
  const shown = useMarked(cardMounted, threadId) && panel.tabs.length > 0 && !panel.shown;
  const paired = shown && jumpShown;
  const glide = played.glide ?? { duration: 0 };
  return <>
    <MotionDiv className="relative z-10" initial={false} animate={{ x: paired ? -((pillWidth ?? 0) + PAIR_GAP) / 2 : 0 }} transition={glide}>{jump}</MotionDiv>
    <AnimatePresence>
      {shown && (
        <MotionDiv key="pill" className="relative z-10" initial={false} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: played.travel(8), transition: played.leave }}>
          <div className="absolute bottom-2 left-1/2 -translate-x-1/2">
            <MotionDiv initial={false} animate={{ x: paired ? (JUMP_WIDTH + PAIR_GAP) / 2 : 0 }} transition={glide}>
              <div ref={pillRef} data-started-pill="" role="group" aria-label={t("startedWork.title")}
                className="chat-jump pointer-events-auto flex h-8 items-center gap-0.5 whitespace-nowrap rounded-full bg-composer p-0.5 text-[13px] text-ink shadow-[0_1px_3px_rgb(28_28_28/0.12)]">
                {panel.tabs.map((tab) => (
                  <button key={tab} type="button" aria-expanded="false" onClick={() => open(threadId, tab)} className={cn(PILL_PART, "px-2")}>
                    <TabLabel tab={tab} running={panel.running[tab]} named={panel.tabs.length === 1} />
                  </button>
                ))}
                <button type="button" aria-label={t("usage.page.more")} aria-expanded="false" onClick={() => open(threadId, panel.tab ?? "agents")} className={cn(PILL_PART, "w-7 justify-center text-ink-tertiary")}>
                  <ChevronUp size={ICON} aria-hidden="true" />
                </button>
              </div>
            </MotionDiv>
          </div>
        </MotionDiv>
      )}
    </AnimatePresence>
  </>;
}
