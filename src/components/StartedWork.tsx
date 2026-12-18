import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CheckCircle2, ChevronDown, ChevronUp, CircleAlert, Clock3, Loader2, Split, Square, type GlyphIcon } from "../icons";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { BENCHO, DURATION, EASE_OUT, SPRING_SETTLE } from "@/lib/motion-presets";
import { pacedOut, pacedSeconds, pacedSpring } from "@/lib/motion-speed";
import { startedWork, stillRunning, type StartedRow, type StartedState, type StartedWork } from "@/lib/started-work";
import { localizedTaskTitle } from "@/lib/task-title";
import { formatElapsed } from "@/lib/working-time";
import { openThread, useStore } from "@/state/store";
import { RollingText } from "./ui/RollingText";
import { MotionDiv, useMotionReduced } from "./ui/SheetMotion";

const opened = new Set<string>();
const cardMounted = new Set<string>();
const watchers = new Set<() => void>();
const watch = (changed: () => void) => {
  watchers.add(changed);
  return () => { watchers.delete(changed); };
};

function mark(threads: Set<string>, threadId: string, on: boolean) {
  if (threads.has(threadId) === on) return;
  if (on) threads.add(threadId); else threads.delete(threadId);
  for (const changed of watchers) changed();
}

const useMarked = (threads: Set<string>, threadId: string) => useSyncExternalStore(watch, () => threads.has(threadId), () => false);

function useStartedWork(threadId: string): StartedWork {
  const { state } = useStore();
  return useMemo(() => startedWork(state.bots, threadId), [state.bots, threadId]);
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
      float: reduced ? fade : { duration: pacedSeconds(DURATION.base), ease },
      glide: reduced ? { duration: 0 } : pacedSpring(SPRING_SETTLE),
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
const NEST_STEP = 24;
const LINE = "flex min-h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-focus touch:min-h-11";
const TRAILING_SLOT = "flex size-7 shrink-0 items-center justify-center";
const BODY_CAP = 208;

function Row({ row, parentBotId, now }: { row: StartedRow; parentBotId: string | undefined; now: number }) {
  const { state, dispatch } = useStore();
  const { Icon, iconClass, label } = STATE[row.state];
  const title = localizedTaskTitle(row.title);
  const running = stillRunning(row.state);
  const said = row.state === "needs-you" || row.state === "failed" ? label() : running ? formatElapsed(now - row.since) : null;
  return (
    <div data-started-row={row.threadId} data-state={row.state} data-depth={row.depth}
      className="flex min-w-0 items-center rounded-lg pr-1 hover:bg-ink/[0.04]" style={{ paddingInlineStart: row.depth * NEST_STEP }}>
      <button type="button" title={t("chat.openThread", { title })} onClick={() => openThread(dispatch, { botId: row.botId, threadId: row.threadId }, state)}
        className={cn(LINE, "flex-1", running ? "text-ink" : "text-ink-tertiary")}>
        <span className={ICON_SLOT}><Icon size={ICON} aria-label={label()} className={iconClass} /></span>
        <span dir="auto" className="min-w-0 truncate">{title}</span>
        {row.botId !== parentBotId && <span className="min-w-0 shrink-[2] truncate text-ink-tertiary">{row.botName}</span>}
      </button>
      {said && <span className={cn("shrink-0 px-1 text-[12px] tabular-nums", row.state === "needs-you" ? "font-medium text-warning" : "text-ink-tertiary")}>{said}</span>}
      {row.kind === "thread" && running
        ? <button type="button" aria-label={t("ambient.stop", { name: title })} title={t("chat.stop")} onClick={() => dispatch({ type: "interrupt", botId: row.botId, threadId: row.threadId })}
            className={cn(TRAILING_SLOT, "rounded-lg text-ink-secondary outline-none hover:bg-ink/[0.06] hover:text-ink focus-visible:ring-2 focus-visible:ring-focus")}>
            <Square size={12} fill="currentColor" aria-hidden="true" />
          </button>
        : <span aria-hidden="true" className={TRAILING_SLOT} />}
    </div>
  );
}

function Title({ running, Chevron }: { running: number; Chevron: GlyphIcon }) {
  return <>
    <span className={ICON_SLOT}><Split size={ICON} aria-hidden="true" className="text-ink-secondary" /></span>
    <span className="font-medium text-ink">{t("startedWork.title")}</span>
    <RollingText text={String(running)} className="font-medium text-ink-secondary" />
    <span aria-hidden="true" className={cn(TRAILING_SLOT, "ml-auto text-ink-tertiary")}><Chevron size={ICON} /></span>
  </>;
}

function Card({ work, threadId, botId }: { work: StartedWork; threadId: string; botId: string | undefined }) {
  const played = useMotion();
  const [finishedOpen, setFinishedOpen] = useState(false);
  const [listRef, listHeight] = useSize<HTMLDivElement>("offsetHeight");
  const now = useSecondsClock();
  const listed = [
    ...work.active.map((row) => ({ key: row.threadId, row })),
    ...(work.finished.length ? [{ key: "finished", row: null }] : []),
    ...(finishedOpen ? work.finished.map((row) => ({ key: row.threadId, row })) : []),
  ];
  return (
    <div className="p-1.5">
      <button type="button" aria-expanded="true" onClick={() => mark(opened, threadId, false)} className={cn(LINE, "pr-1 hover:bg-ink/[0.04]")}>
        <Title running={work.running} Chevron={ChevronDown} />
      </button>
      <MotionDiv initial={false} animate={{ height: listHeight === null ? "auto" : Math.min(listHeight, BODY_CAP) }} transition={played.fold}
        className="scroll-fade-list overflow-y-auto overscroll-contain">
        <div ref={listRef} role="list" className="relative flex flex-col">
          <AnimatePresence initial={false} mode="popLayout">
            {listed.map(({ key, row }) => (
              <motion.div key={key} role="listitem" layout="position"
                initial={{ opacity: 0, y: played.travel(-4) }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: played.leave }} transition={played.row}>
                {row ? <Row row={row} parentBotId={botId} now={now} /> : (
                  <button type="button" data-started-finished="" aria-expanded={finishedOpen} onClick={() => setFinishedOpen((shown) => !shown)}
                    className={cn(LINE, "pr-1 text-ink-tertiary hover:bg-ink/[0.04]")}>
                    <span className={ICON_SLOT}><CheckCircle2 size={ICON} aria-hidden="true" /></span>
                    <RollingText text={t("startedWork.finished", { count: work.finished.length })} />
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
    </div>
  );
}

export function StartedWorkCard({ threadId, botId }: { threadId: string; botId: string | undefined }) {
  const work = useStartedWork(threadId);
  const open = useMarked(opened, threadId);
  const played = useMotion();
  useEffect(() => {
    if (!work.running) mark(opened, threadId, false);
  }, [work.running, threadId]);
  useEffect(() => {
    mark(cardMounted, threadId, true);
    return () => mark(cardMounted, threadId, false);
  }, [threadId]);
  return (
    <AnimatePresence initial={false}>
      {open && work.running > 0 && (
        <MotionDiv key="card" data-started-work="" role="region" aria-label={t("startedWork.title")}
          initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={played.fold}
          className="relative z-[1] mx-3 -mb-3 overflow-hidden rounded-t-2xl border-[0.5px] border-b-0 border-ink/10 bg-composer pb-3">
          <Card work={work} threadId={threadId} botId={botId} />
        </MotionDiv>
      )}
    </AnimatePresence>
  );
}

const PAIR_GAP = 8;
const JUMP_WIDTH = 32;

export function StartedWorkPill({ threadId, jump, jumpShown }: { threadId: string; jump: ReactNode; jumpShown: boolean }) {
  const work = useStartedWork(threadId);
  const open = useMarked(opened, threadId);
  const played = useMotion();
  const [pillRef, pillWidth] = useSize<HTMLButtonElement>("offsetWidth");
  const shown = useMarked(cardMounted, threadId) && work.running > 0 && !open;
  const paired = shown && jumpShown;
  return <>
    <MotionDiv className="relative z-10" initial={false} animate={{ x: paired ? -((pillWidth ?? 0) + PAIR_GAP) / 2 : 0 }} transition={played.glide}>{jump}</MotionDiv>
    <AnimatePresence>
      {shown && (
        <MotionDiv key="pill" className="relative z-10" initial={{ opacity: 0, y: played.travel(8) }} animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: played.travel(8), transition: played.leave }} transition={played.float}>
          <div className="absolute bottom-2 left-1/2 -translate-x-1/2">
            <MotionDiv initial={false} animate={{ x: paired ? (JUMP_WIDTH + PAIR_GAP) / 2 : 0 }} transition={played.glide}>
              <button ref={pillRef} type="button" data-started-pill="" aria-expanded="false" onClick={() => mark(opened, threadId, true)}
                className="pointer-events-auto flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full bg-composer pl-2.5 pr-0.5 text-[13px] shadow-[0_1px_3px_rgb(28_28_28/0.12)] inset-ring-[0.5px] inset-ring-ink/[0.12] transition-colors duration-[120ms] ease-out hover:bg-[color-mix(in_srgb,var(--color-composer),var(--color-ink)_6%)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
                <Title running={work.running} Chevron={ChevronUp} />
              </button>
            </MotionDiv>
          </div>
        </MotionDiv>
      )}
    </AnimatePresence>
  </>;
}
