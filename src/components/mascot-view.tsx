import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import { TAKO_VIEWBOX, surfaceInk } from "@/tako/draw";
import { createTako, stillTakoMarkup, takoReaction, type TakoBot } from "@/tako/engine";
import { takoMotion } from "@/tako/poses";
import { takoLookId } from "../../shared/tako-looks";
import { EXPRESSION_STATES, type MarkGaze, type MarkPoke, type MarkReaction } from "./mascot-engine";
import { usePrefersReducedMotion } from "./mascot-clock";
import { onMascotCue } from "./mascot-events";

const useClientLayoutEffect = typeof document === "undefined" ? useEffect : useLayoutEffect;

const WATCH_MS = 1400;
const COMPOSER_GAZE = { x: 0.15, y: 0.75 };
const POKE_REACTION: Record<MarkPoke, MarkReaction> = { spin: "spin", bounce: "hop", nod: "nod" };

export interface DuskMarkProps {
  /** Any look id a bot was saved with; unknown ids draw the plain tako. */
  look?: string | null;
  /** CSS paint for the body and its look. */
  colour: string;
  /** CSS paint for the eyes and a hat's brim line. */
  eyes?: string;
  state?: string;
  size?: number;
  /** False draws the state's still frame once and never moves. */
  animated?: boolean;
  /** A resting mark looks up, surprised, while the pointer is on it. */
  emphasized?: boolean;
  /** Where the mark looks, -1..1 on each axis with y down; null looks about on its own. */
  gaze?: MarkGaze | null;
  /** Index into the older expression list, held until it changes. */
  expression?: number;
  label?: string | null;
  /** False: no motion of its own between turns. */
  life?: boolean;
  /** False shows the tako pondering where a thinking state would play the three dots. */
  thinkingDots?: boolean;
  /** The bot whose app moments (a message typed, a chat opened) this mark answers. */
  cueKey?: string;
  className?: string;
  style?: CSSProperties;
}

export interface DuskMarkHandle {
  blink: () => void;
  spin: (durationMs?: number) => void;
  setExpression: (index: number) => void;
  /** No kind plays a random tap reaction. */
  poke: (kind?: MarkPoke) => void;
  react: (kind: MarkReaction) => void;
}

const expressionState = (index: number) => EXPRESSION_STATES[((index % EXPRESSION_STATES.length) + EXPRESSION_STATES.length) % EXPRESSION_STATES.length]!;

export const DuskMark = forwardRef<DuskMarkHandle, DuskMarkProps>(function DuskMark(
  { look, colour, eyes, state = "idle", size = 44, animated = true, emphasized = false, gaze = null, expression, label, life = true, thinkingDots = true, cueKey, className, style },
  ref,
) {
  const lookId = takoLookId(look);
  const svg = useRef<SVGSVGElement>(null);
  const bot = useRef<TakoBot | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const shown = held ?? (expression !== undefined ? expressionState(expression) : emphasized && state === "idle" ? "surprised" : state);
  const moving = animated && !usePrefersReducedMotion();
  const paint = { ink: surfaceInk(colour), face: eyes || "#fff", look: lookId };
  const still = stillTakoMarkup(shown, paint, gaze);
  const [firstFrame] = useState(still);
  const watching = useRef(false);
  const latest = useRef({ shown, paint, life, gaze });
  latest.current = { shown, paint, life, gaze };
  const applyLook = () => bot.current?.look(watching.current ? COMPOSER_GAZE : latest.current.gaze);

  useClientLayoutEffect(() => {
    if (!moving || !svg.current) return;
    const p = latest.current;
    const made = createTako(svg.current, { state: p.shown, size, paint: p.paint, life: p.life, thinkingDots });
    bot.current = made;
    applyLook();
    return () => { made.destroy(); bot.current = null; };
  }, [moving, size, thinkingDots]);

  useEffect(() => { bot.current?.setState(shown); }, [shown]);
  useEffect(() => { bot.current?.setPaint(latest.current.paint); }, [colour, eyes, lookId]);
  useEffect(() => { bot.current?.setLife(life); }, [life]);
  useEffect(() => { applyLook(); }, [gaze?.x, gaze?.y, gaze === null]);

  useEffect(() => {
    if (!cueKey) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onMascotCue(cueKey, (cue) => {
      if (cue !== "watch") {
        const kind = takoReaction(cue);
        if (kind) bot.current?.react(kind);
        return;
      }
      clearTimeout(timer);
      watching.current = true;
      applyLook();
      timer = setTimeout(() => { watching.current = false; applyLook(); }, WATCH_MS);
    });
    return () => { off(); clearTimeout(timer); watching.current = false; };
  }, [cueKey]);

  useImperativeHandle(ref, () => ({
    blink: () => bot.current?.blink(),
    spin: () => bot.current?.react("spin"),
    setExpression: (index: number) => setHeld(expressionState(index)),
    poke: (kind?: MarkPoke) => (kind ? bot.current?.react(POKE_REACTION[kind]) : bot.current?.poke()),
    react: (kind: MarkReaction) => bot.current?.react(kind),
  }), []);

  return (
    <span
      data-dusk-mark=""
      data-look={lookId}
      data-state={state}
      data-motion={takoMotion(shown, false)}
      data-colour={colour}
      data-eyes={eyes || "#fff"}
      role={label ? "img" : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
      className={className}
      style={{ display: "inline-block", position: "relative", width: size, height: size, flexShrink: 0, ...style }}
      onDoubleClick={moving ? () => bot.current?.poke() : undefined}
    >
      <svg
        ref={svg}
        aria-hidden="true"
        width={size}
        height={size}
        viewBox={TAKO_VIEWBOX}
        overflow="visible"
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
        dangerouslySetInnerHTML={{ __html: moving ? firstFrame : still }}
      />
    </span>
  );
});
