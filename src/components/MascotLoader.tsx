import { useEffect, useRef, useState } from "react";
import type { MarkState } from "./mascot-engine";
import { DuskMark, type DuskMarkHandle } from "./mascot-view";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { MASCOT_INK } from "@/lib/mascot";
import { APPEAR_AFTER_MS, ARRIVE_MS, loadingFace, loadingLaunch, loadingLineAt, type LoadingFace } from "@/lib/mascot-loading";
import type { LocaleKey } from "@/locales";

const TICK_MS = 200;
const HAPPY_MS = 160;
const EXIT_MS = 240;
/** what comes next starts arriving once the mascot is mostly gone, so the two never sit on top of each other */
const HANDOFF_MS = 110;
/** Ready content never waits longer than this behind the mascot's goodbye. */
export const MAX_HOLD_MS = HAPPY_MS + HANDOFF_MS;
/** A mascot seen for less than its own arrival just fades: no cheer and no hop for a wait that was over almost at once. */
const SHORT_STAY_MS = ARRIVE_MS;
/** How long after a loader is gone the next one still counts as the same wait. */
const SAME_WAIT_MS = 1000;
const EASE_OUT = "cubic-bezier(.22, 1, .36, 1)";
let mounted = 0;
let lastGoneAt = Number.NEGATIVE_INFINITY;
/** A loader is on screen, or left a moment ago: the loader that follows continues the wait instead of arriving again. */
export function loaderRecentlyShown(now = performance.now()): boolean {
  return mounted > 0 || now - lastGoneAt < SAME_WAIT_MS;
}

/**
 * The one whole-screen wait: one of the startup card's crew in this launch's colour, alive while it waits (it hops in,
 * blinks, looks about, hops, naps if it runs long), a short line that changes now and then, and a cheer and a hop away
 * once `leaving`, after which `onGone` runs. A wait shorter than a moment never shows it. `waking`: the computer is
 * still starting, so the mascot naps first and wakes up. `naps` false keeps it awake however long the wait runs.
 */
export function MascotLoader({ leaving = false, onExit, onGone, waking = false, naps = true, resumed = false, size = 80, first, say, className, lineClassName }: {
  leaving?: boolean;
  /** the hop away starts: what comes next can arrive under it */
  onExit?: () => void;
  onGone?: () => void;
  waking?: boolean;
  naps?: boolean;
  /** another loader was just on screen (see `loaderRecentlyShown`): this one is there at once, without arriving */
  resumed?: boolean;
  /** the mascot's box in CSS pixels */
  size?: number;
  /** a line said before any of the playful ones, while it is still true */
  first?: string;
  /** a line said instead of the playful ones for as long as it is given; it may wrap to a second line */
  say?: string;
  className?: string;
  lineClassName?: string;
}) {
  const [look] = useState(() => loadingLaunch());
  const reduced = useReducedMotion() ?? false;
  const mark = useRef<DuskMarkHandle>(null);
  const gone = useRef(onGone);
  gone.current = onGone;
  const exit = useRef(onExit);
  exit.current = onExit;
  const dozeFrom = useRef<number | null>(null);
  const [shown, setShown] = useState((look.seen || resumed) && !leaving);
  const shownAt = useRef<number | null>(shown ? performance.now() : null);
  const [phase, setPhase] = useState<"waiting" | "happy" | "exit" | "fade">("waiting");
  const read = (): { face: LoadingFace; line: LocaleKey } => {
    const elapsed = performance.now() - look.start;
    const face = naps ? loadingFace(elapsed, look.mood, dozeFrom.current) : look.mood;
    return { face, line: loadingLineAt(elapsed, face) };
  };
  const [now, setNow] = useState(read);

  useEffect(() => {
    mounted += 1;
    return () => { mounted -= 1; lastGoneAt = performance.now(); };
  }, []);

  useEffect(() => {
    if (!waking || dozeFrom.current !== null) return;
    dozeFrom.current = performance.now() - look.start;
    setNow(read());
  }, [waking]);

  useEffect(() => {
    if (shown) return;
    const timer = setTimeout(() => {
      look.seen = true;
      shownAt.current = performance.now();
      mark.current?.react("open");
      setShown(true);
    }, APPEAR_AFTER_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  useEffect(() => {
    if (phase !== "waiting") return;
    const timer = setInterval(() => {
      const next = read();
      setNow((was) => (was.face === next.face && was.line === next.line ? was : next));
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    if (!leaving) return;
    if (!shown) { exit.current?.(); gone.current?.(); return; }
    if (performance.now() - (shownAt.current ?? 0) < SHORT_STAY_MS) {
      setPhase("fade");
      exit.current?.();
      const done = setTimeout(() => gone.current?.(), EXIT_MS);
      return () => clearTimeout(done);
    }
    setPhase("happy");
    mark.current?.react("cheer");
    const hop = setTimeout(() => setPhase("exit"), HAPPY_MS);
    const next = setTimeout(() => exit.current?.(), MAX_HOLD_MS);
    const done = setTimeout(() => gone.current?.(), HAPPY_MS + EXIT_MS);
    return () => { clearTimeout(hop); clearTimeout(next); clearTimeout(done); };
  }, [leaving]);

  const line = say ?? (first && now.line === "loading.line.loading" ? first : t(now.line));
  const exiting = phase === "exit" || phase === "fade";
  const state: MarkState = phase === "waiting" ? now.face : "happy";

  return (
    <div data-mascot-loader={phase} data-loader-face={phase === "waiting" ? now.face : "happy"} className={cn("relative flex flex-col items-center", className)}
      style={{ width: size, height: size, opacity: shown && !exiting ? 1 : 0, transition: `opacity ${exiting ? EXIT_MS : 200}ms ${EASE_OUT}` }}>
      <span role="status" className="sr-only">{t("loading.status")}</span>
      <DuskMark ref={mark} colour={MASCOT_INK[look.color]} state={state} size={size} animated={!reduced} thinkingDots={false} />
      <span aria-hidden style={{ opacity: exiting ? 0 : 1, transition: "opacity 120ms ease-out" }} className={cn("absolute left-1/2 top-full mt-7 grid -translate-x-1/2 place-items-center text-[16px] font-medium leading-[22px] text-ink-secondary", say ? "w-[min(300px,calc(100vw-48px))]" : "h-[22px] w-[260px]", lineClassName)}>
        <AnimatePresence initial={false}>
          <motion.span
            key={line}
            className={cn("col-start-1 row-start-1", say ? "text-center text-balance" : "whitespace-nowrap")}
            initial={reduced ? { opacity: 0 } : { opacity: 0, transform: "translateY(8px)", filter: "blur(4px)" }}
            animate={{ opacity: 1, transform: "translateY(0px)", filter: "blur(0px)" }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, transform: "translateY(-6px)", filter: "blur(4px)" }}
            transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
          >
            {line}
          </motion.span>
        </AnimatePresence>
      </span>
    </div>
  );
}
