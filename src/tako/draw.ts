import { takoLookId } from "../../shared/tako-looks.ts";
import { TAKO_LOOKS } from "./looks.ts";
import type { TakoEye, TakoPose } from "./poses.ts";

export const TAKO_VIEWBOX = "-40 -43 80 80";

const BRIM_LINE_WIDTH = 2.3;
const EYE_X = 11.5, EYE_Y = -2, LENS_X = 12.5, LENS_Y = -2.5;
const SHADES_BRIDGE = `<rect x="-4" y="-7" width="8" height="3.5"/>`;
const SHADES_FOLLOW_GAZE = 0.5;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const f = (n: number) => Math.round(n * 100) / 100;
const pill = (x: number, y: number, w: number, h: number, turn = 0) =>
  `<rect x="${f(x - w / 2)}" y="${f(y - h / 2)}" width="${f(w)}" height="${f(h)}" rx="${f(Math.min(w, h) / 2)}"${turn ? ` transform="rotate(${turn} ${f(x)} ${f(y)})"` : ""}/>`;
const squashed = (cx: number, cy: number, open: number, inner: string) =>
  `<g transform="translate(${f(cx)} ${f(cy)}) scale(1 ${f(Math.max(0.15, clamp01(open)))}) translate(${f(-cx)} ${f(-cy)})">${inner}</g>`;

const EYE_DROP: Partial<Record<TakoEye, number>> = { sad: 9, angry: 3, sleepy: 4 };

function eye(kind: TakoEye, side: number, p: TakoPose, paint: string): string {
  const x = side * EYE_X + p.lookX, y = EYE_Y + p.lookY;
  if (kind !== "pill" && kind !== "round" && p.open < 1) {
    return squashed(x, y + (EYE_DROP[kind] ?? 0), p.open, eye(kind, side, { ...p, open: 1 }, paint));
  }
  const line = (d: string) => `<path d="${d}" fill="none" style="stroke:${paint}" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>`;
  const narrow = 1 - 0.25 * clamp01((side * p.lookX) / 6), open = clamp01(p.open);
  if (kind === "happy") return line(`M ${f(x - 6.5)} ${f(y + 3)} Q ${f(x)} ${f(y - 8)} ${f(x + 6.5)} ${f(y + 3)}`);
  if (kind === "squeeze") return line(`M ${f(x + side * 5)} ${f(y - 6)} L ${f(x - side * 4)} ${f(y)} L ${f(x + side * 5)} ${f(y + 6)}`);
  if (kind === "sad") return pill(x, y + 9, 6.5, 12, side * -28);
  if (kind === "angry") return pill(x, y + 3, 6.5, 12, side * 28);
  if (kind === "sleepy") return pill(x, y + 4, 13, 5.5);
  if (kind === "round") return pill(x, y, 10 * narrow, Math.max(2.6, 10.5 * open));
  return pill(x, y, 7 * narrow, Math.max(2.6, 16 * open));
}

type LensShape = { w: number; h: number; r: number; drop: number; turn: number };
const CALM_LENS: LensShape = { w: 19, h: 13, r: 5, drop: 0, turn: 0 };
const LENS: Record<Exclude<TakoEye, "happy">, LensShape> = {
  pill: CALM_LENS,
  round: CALM_LENS,
  sad: { w: 19, h: 13, r: 5, drop: 1.5, turn: 14 },
  angry: { w: 19, h: 13, r: 5, drop: 1.5, turn: -14 },
  sleepy: { w: 19, h: 6.5, r: 3.25, drop: 1.5, turn: 0 },
  squeeze: { w: 18, h: 18, r: 9, drop: 0, turn: 0 },
};

function lens(kind: TakoEye, side: number, paint: string): string {
  const cx = side * LENS_X;
  if (kind === "happy") {
    return `<path d="M ${cx - 9.5} 3.5 Q ${cx} -17 ${cx + 9.5} 3.5 Q ${cx} -4.5 ${cx - 9.5} 3.5 Z" style="stroke:${paint}" stroke-width="2" stroke-linejoin="round"/>`;
  }
  const o = LENS[kind], cy = LENS_Y + o.drop;
  return `<rect x="${cx - o.w / 2}" y="${cy - o.h / 2}" width="${o.w}" height="${o.h}" rx="${o.r}"${o.turn ? ` transform="rotate(${side * o.turn} ${cx} ${cy})"` : ""}/>`;
}

function shades(p: TakoPose, paint: string): string {
  const lenses = [-1, 1].map((side) => {
    const drawn = lens(p.eye, side, paint);
    return p.open < 1 ? squashed(side * LENS_X, LENS_Y, p.open, drawn) : drawn;
  }).join("");
  return `<g transform="translate(${f(p.lookX * SHADES_FOLLOW_GAZE)} ${f(p.lookY * SHADES_FOLLOW_GAZE)})">${lenses}${SHADES_BRIDGE}</g>`;
}

function thinkingDots(p: TakoPose, ink: string): string {
  let out = "";
  for (let i = 0; i < 3; i++) {
    const d = Math.min(Math.abs(p.litDot - i), 3 - Math.abs(p.litDot - i)), lit = clamp01(1 - d);
    out += `<circle cx="${(i - 1) * 15}" cy="0" r="${f((4.4 + 2.4 * lit) * p.dots)}" style="fill:${ink}" opacity="${f(0.5 + 0.5 * lit)}"/>`;
  }
  return out;
}

function ear(side: number, raised: number): string {
  return `<ellipse cx="${side * 25}" cy="-25" rx="13.5" ry="8.5" transform="rotate(${f(-side * raised)} ${side * 16} -20) rotate(${-side * 32} ${side * 25} -25)"/>`;
}

const attributeSafe = (css: string) => css.replace(/["<>&]/g, "");

export interface TakoPaint {
  ink: string;
  face?: string;
  look?: string | null;
}

export function takoMarkup(p: TakoPose, paint: TakoPaint): string {
  const ink = attributeSafe(paint.ink), face = attributeSafe(paint.face ?? "#fff"), look = paint.look;
  let out = p.dots > 0 ? thinkingDots(p, ink) : "";
  if (p.dots >= 1) return out;
  const id = takoLookId(look), worn = id === "shades" ? null : TAKO_LOOKS[id];
  const bumps = [0, 1, 2, 3].map((i) => `q -8.5 ${f(12 + p.ripple * Math.sin(p.ripplePhase + i * 1.7))} -17 0`).join(" ");
  const eyes = worn ? eye(p.eye, -1, p, face) + eye(p.eye, 1, p, face) : shades(p, face);
  const brim = worn?.brim ? `<path d="${worn.brim}" fill="none" style="stroke:${face}" stroke-width="${BRIM_LINE_WIDTH}" stroke-linecap="round" stroke-linejoin="round"/>` : "";
  out += `<g transform="translate(${f(p.x)} ${f(p.y)}) scale(${f(1 - p.dots)}) translate(0 26) rotate(${f(p.tilt)}) scale(${f(p.scaleX)} ${f(p.scaleY)}) translate(0 -26)">`
    + `<g style="fill:${ink};stroke:${ink}" stroke-width="0"><path d="M 34 22 ${bumps} C -41 -8 -25 -31 0 -31 C 25 -31 41 -8 34 22 Z"/>${ear(-1, p.earRaiseL)}${ear(1, p.earRaiseR)}${worn?.ink ?? ""}</g>`
    + `${brim}<g style="fill:${face}">${eyes}</g></g>`;
  return out;
}

const DARK_SURFACE_INK: Record<string, string> = { "#604878": "--tako-plum", "#4744e2": "--tako-indigo" };

export function surfaceInk(ink: string): string {
  const variable = DARK_SURFACE_INK[ink.toLowerCase()];
  return variable ? `var(${variable}, ${ink})` : ink;
}
