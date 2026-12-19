import type { LocaleKey } from "@/locales";
import { HANDED_KEY } from "./switch-hold-key";
import { MASCOT_INK, PICKER_COLORS, type MausColor } from "./mascot";

/** How the loading mascot carries itself through one launch: looking about, hopping in place, mulling, all ears. */
export const LOADING_MOODS = ["searching", "waiting", "thinking", "listening"] as const;
export type LoadingMood = (typeof LOADING_MOODS)[number];
export type LoadingFace = LoadingMood | "sleeping" | "waking" | "happy";

const LAST_COLOUR = "dusk.loading.colour";
// white eyes on a yellow body read too faintly at loading size
const PALE = new Set<MausColor>(["yellow"]);

/** A colour and mood for this launch; never the colour the last launch wore. */
export function pickLoadingLook(last: string | null, random: () => number = Math.random): { color: MausColor; mood: LoadingMood } {
  const colours = PICKER_COLORS.filter((color) => color !== last && !PALE.has(color));
  return {
    color: colours[Math.floor(random() * colours.length)] ?? "blue",
    mood: LOADING_MOODS[Math.floor(random() * LOADING_MOODS.length)] ?? "searching",
  };
}

let launch: { start: number; color: MausColor; mood: LoadingMood; seen: boolean } | null = null;

/** The mascot a page hands on to the page a switch of place opens: who it is, how long it has been on screen, and the
 * ink it is drawn in and the ground under it, for the next page to paint before its own code has loaded. */
export type HandedLook = { color: MausColor; mood: LoadingMood; elapsed: number; ink?: string; ground?: string };

/** Only after this long on screen has the mascot appeared (MascotLoader waits as long before it shows). */
export const APPEAR_AFTER_MS = 220;

const handedOf = (value: unknown): HandedLook | null => {
  if (!value || typeof value !== "object") return null;
  const { color, mood, elapsed } = value as Record<string, unknown>;
  if (!PICKER_COLORS.includes(color as MausColor) || !LOADING_MOODS.includes(mood as LoadingMood)) return null;
  if (typeof elapsed !== "number" || !Number.isFinite(elapsed) || elapsed < 0) return null;
  return { color: color as MausColor, mood: mood as LoadingMood, elapsed };
};

/** One loading look and clock for the whole launch, so every screen that waits shows the same mascot, mid-story. A page
 * that a switch of place opened goes on with the mascot the page before `handed` on, where it was. */
export function loadingLaunch(now = performance.now(), handed: () => unknown = handedByDesktop) {
  if (launch) return launch;
  const came = handedOf(handed());
  if (came) {
    launch = { start: now - came.elapsed, color: came.color, mood: came.mood, seen: came.elapsed >= APPEAR_AFTER_MS };
    return launch;
  }
  let last: string | null = null;
  try { last = localStorage.getItem(LAST_COLOUR); } catch { /* storage off: any colour */ }
  launch = { start: now, ...pickLoadingLook(last), seen: false };
  try { localStorage.setItem(LAST_COLOUR, launch.color); } catch { /* storage off */ }
  return launch;
}

function handedByDesktop(): unknown {
  if (typeof window === "undefined") return null;
  const held = (window as unknown as Record<string, unknown>)[HANDED_KEY];
  if (held) return held;
  try { return window.duskDesktop?.workspaces?.takeLook?.() ?? null; } catch { return null; }
}

/** A switch of place began: the same mascot waits again from the start, hopping in as on launch. */
export function restartLoadingLaunch(now = performance.now()) {
  const look = loadingLaunch(now);
  look.start = now;
  look.seen = false;
  return look;
}

/** The mascot as it is now, to hand on to the page a switch of place opens. */
export function handLoadingLook(now = performance.now(), ground?: string): HandedLook {
  const look = loadingLaunch(now);
  return { color: look.color, mood: look.mood, elapsed: Math.max(0, now - look.start), ink: MASCOT_INK[look.color], ...(ground ? { ground } : {}) };
}

export function resetLoadingLaunch() { launch = null; }

const NAP_MS = 2600;
const STRETCH_MS = 1700;
const DOZE_AFTER_MS = 9000;
const DOZE_EVERY_MS = 20000;

/** The face at `elapsed` ms into the wait: its mood, and once the wait runs long (or the computer is still starting),
 * a short nap and a wake-up, again every so often. */
export function loadingFace(elapsed: number, mood: LoadingMood, dozeFrom: number | null): LoadingFace {
  const from = dozeFrom ?? DOZE_AFTER_MS;
  if (elapsed < from) return mood;
  const k = (elapsed - from) % DOZE_EVERY_MS;
  return k < NAP_MS ? "sleeping" : k < NAP_MS + STRETCH_MS ? "waking" : mood;
}

const STEPS: Array<[number, LocaleKey]> = [
  [0, "loading.line.loading"],
  [2200, "loading.line.warmingUp"],
  [4800, "loading.line.wakingCrew"],
  [7800, "loading.line.gettingChats"],
  [11000, "loading.line.almostThere"],
];
const LATER: LocaleKey[] = ["loading.line.stillOnIt", "loading.line.anyMoment", "loading.line.almostThere"];
const LATER_FROM = 14500;
const LATER_EVERY = 3600;

/** The short line under the mascot at `elapsed` ms; a nap and its wake-up read as a stretch. */
export function loadingLineAt(elapsed: number, face: LoadingFace): LocaleKey {
  if (face === "sleeping" || face === "waking") return "loading.line.stretching";
  if (elapsed >= LATER_FROM) return LATER[Math.floor((elapsed - LATER_FROM) / LATER_EVERY) % LATER.length]!;
  let key = STEPS[0]![1];
  for (const [at, line] of STEPS) if (elapsed >= at) key = line;
  return key;
}

export const ARRIVE_MS = 650;
