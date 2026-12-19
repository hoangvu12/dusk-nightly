import { ATTENTION, attentionGaze, watchPointer, type Point } from "../components/mascot-attention.ts";
import type { MarkGaze, MarkReaction } from "../components/mascot-engine.ts";
import { takoMarkup, type TakoPaint } from "./draw.ts";
import { DOTS_MIN_PX, TakoPlayer, stillPose, takoMotion, type TakoMotionName } from "./poses.ts";

const FRAME_SECONDS = 1 / 30;
const PET_AFTER_SECONDS = 0.45;
const CHILL_AFTER_SECONDS = 90;
const CHILL_SETTLE_SECONDS = 4.6;
const BLINK_SECONDS = 0.16;
const STILL_GAZE = { x: 6, y: 4 };

const REACTION_OF: Record<string, MarkReaction> = {
  hop: "hop", greet: "greet", startle: "startle", cheer: "cheer", nod: "nod", spin: "spin", wiggle: "wiggle", lookAround: "lookAround",
  open: "open", tap: "tap", surprise: "startle", celebrate: "cheer", twirl: "spin", peek: "lookAround", bounce: "hop", perk: "cheer",
  shake: "wiggle", squish: "startle", dizzy: "spin", nudge: "nod", huff: "wiggle", sigh: "nod", laugh: "cheer", stretch: "hop",
  swell: "hop", dip: "nod", heart: "greet", love: "greet", boing: "cheer", wobble: "wiggle",
};
const POKES: MarkReaction[] = ["tap", "spin", "hop", "wiggle"];

export function takoReaction(kind: string): MarkReaction | null {
  return Object.hasOwn(REACTION_OF, kind) ? REACTION_OF[kind]! : null;
}

export function stillTakoMarkup(state: string, paint: TakoPaint, gaze: MarkGaze | null = null): string {
  const pose = stillPose(takoMotion(state, false));
  return takoMarkup(gaze ? { ...pose, lookX: gaze.x * STILL_GAZE.x, lookY: gaze.y * STILL_GAZE.y } : pose, paint);
}

export interface TakoOptions {
  state: string;
  size: number;
  paint: TakoPaint;
  life: boolean;
  thinkingDots: boolean;
}

export interface TakoBot {
  setState(state: string): void;
  react(kind: MarkReaction): void;
  poke(): void;
  blink(): void;
  look(gaze: MarkGaze | null): void;
  setPaint(paint: TakoPaint): void;
  setLife(life: boolean): void;
  destroy(): void;
}

interface Live { visible: boolean; draw(now: number): void }

const live = new Set<Live>();
let raf = 0;
let seen: IntersectionObserver | null = null;
const observed = new Map<Element, Live>();

const seconds = () => performance.now() / 1000;

function loop(ms: number) {
  raf = 0;
  if (!live.size) return;
  for (const one of live) if (one.visible) one.draw(ms / 1000);
  raf = requestAnimationFrame(loop);
}

function observe(el: Element, one: Live) {
  if (typeof IntersectionObserver !== "function") return;
  seen ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const owner = observed.get(entry.target);
      if (owner) owner.visible = entry.isIntersecting;
    }
  }, { rootMargin: "120px" });
  observed.set(el, one);
  seen.observe(el);
}

export function createTako(svg: SVGSVGElement, options: TakoOptions): TakoBot {
  let { state, paint, life } = options;
  const follows = options.size >= ATTENTION.minPx;
  const dotsShown = options.thinkingDots && options.size >= DOTS_MIN_PX;
  const player = new TakoPlayer(takoMotion(state, dotsShown), seconds());
  let drawnAt = -Infinity, idleSince = seconds(), insideSince: number | null = null, blinkAt = -Infinity;
  let asked: MarkGaze | null = null, noticed: MarkGaze | null = null, pointerMovedAt = -Infinity;
  let rect: DOMRect | null = null, rectAt = -Infinity;

  const motionNow = (now: number): TakoMotionName => {
    if (insideSince !== null && now - insideSince >= PET_AFTER_SECONDS) return "petted";
    const named = takoMotion(state, dotsShown);
    if (named !== "idle") return named;
    if (!life) return "logo";
    const idleFor = now - idleSince - CHILL_AFTER_SECONDS;
    if (idleFor < 0) return "idle";
    return idleFor < CHILL_SETTLE_SECONDS ? "chilling" : "chilled";
  };

  const one: Live = {
    visible: true,
    draw(now) {
      if (now - drawnAt < FRAME_SECONDS) return;
      drawnAt = now;
      player.play(motionNow(now), now);
      const pose = player.frame(now, asked ?? noticed);
      const sinceBlink = (now - blinkAt) / BLINK_SECONDS;
      if (sinceBlink < 1) pose.open = Math.min(pose.open, Math.abs(2 * sinceBlink - 1));
      svg.innerHTML = takoMarkup(pose, paint);
    },
  };

  const boxNow = (now: number) => {
    if (!rect || now - rectAt > ATTENTION.rectMs / 1000) { rect = svg.getBoundingClientRect(); rectAt = now; }
    return rect;
  };
  const onPointer = (point: Point | null) => {
    const now = seconds();
    if (!point) { insideSince = null; noticed = null; return; }
    const box = boxNow(now);
    const inside = point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;
    insideSince = inside ? insideSince ?? now : null;
    if (!follows) return;
    const gaze = attentionGaze(box, point);
    if (gaze) { idleSince = now; pointerMovedAt = now; }
    noticed = gaze;
  };
  const unwatch = watchPointer(onPointer);
  const settle = setInterval(() => {
    if (noticed && seconds() - pointerMovedAt > ATTENTION.holdMs / 1000) noticed = null;
  }, 400);

  live.add(one);
  observe(svg, one);
  raf ||= requestAnimationFrame(loop);

  return {
    setState(next) {
      if (next === state) return;
      state = next;
      idleSince = seconds();
    },
    react(kind) { player.react(kind, seconds()); idleSince = seconds(); },
    poke() { player.react(POKES[Math.floor(Math.random() * POKES.length)]!, seconds()); idleSince = seconds(); },
    blink() { blinkAt = seconds(); },
    look(gaze) { asked = gaze; },
    setPaint(next) { paint = next; drawnAt = -Infinity; },
    setLife(next) { life = next; },
    destroy() {
      unwatch();
      clearInterval(settle);
      live.delete(one);
      seen?.unobserve(svg);
      observed.delete(svg);
    },
  };
}
