import type { MarkGaze, MarkReaction, MarkState } from "../components/mascot-engine.ts";

export type TakoEye = "pill" | "round" | "happy" | "squeeze" | "sad" | "angry" | "sleepy";

export interface TakoPose {
  x: number; y: number; tilt: number; scaleX: number; scaleY: number; lookX: number; lookY: number;
  eye: TakoEye; open: number; earRaiseL: number; earRaiseR: number; ripple: number; ripplePhase: number; dots: number; litDot: number;
}

const REST: TakoPose = { x: 0, y: 0, tilt: 0, scaleX: 1, scaleY: 1, lookX: 0, lookY: 0, eye: "pill", open: 1, earRaiseL: 0, earRaiseR: 0, ripple: 2.5, ripplePhase: 0, dots: 0, litDot: 0 };

const TAU = Math.PI * 2;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const ease = (v: number) => v * v * (3 - 2 * v);
const seg = (t: number, a: number, b: number) => ease(clamp01((t - a) / (b - a)));
const hold = (t: number, a: number, b: number, c: number, d: number) => seg(t, a, b) - seg(t, c, d);
const pulse = (t: number, t0: number, dur: number) => (t < t0 || t > t0 + dur ? 0 : Math.sin((Math.PI * (t - t0)) / dur));
const sine = (t: number, period: number) => Math.sin((TAU * t) / period);

interface TakoMotion { seconds: number; stillAt: number; pose(t: number): Partial<TakoPose> }

const MOTIONS = {
  idle: { seconds: 6, stillAt: 0, pose(t) {
    const b = sine(t, 3), look = hold(t, 2, 2.25, 3.2, 3.45);
    return { scaleY: 1 + 0.018 * b, scaleX: 1 - 0.012 * b, lookX: 5 * look, lookY: -1.5 * look,
      open: 1 - pulse(t, 1.2, 0.16) - pulse(t, 4.3, 0.15) - pulse(t, 4.55, 0.15),
      earRaiseR: 14 * pulse(t, 3.6, 0.25), earRaiseL: 10 * pulse(t, 5.2, 0.25), ripplePhase: (TAU * t) / 3 };
  } },
  thinking: { seconds: 4, stillAt: 1.2, pose(t) {
    return { dots: hold(t, 0, 0.35, 3.65, 4), litDot: (t * 2.5) % 3 };
  } },
  pondering: { seconds: 4, stillAt: 1, pose(t) {
    const bob = sine(t, 2);
    return { lookY: -4, lookX: 1.5 * sine(t, 4), y: 1.2 * bob, scaleY: 1 - 0.012 * bob, scaleX: 1 + 0.008 * bob,
      open: 1 - pulse(t, 2.6, 0.16), earRaiseL: 6, earRaiseR: 6, ripple: 1.8, ripplePhase: (TAU * t) / 2 };
  } },
  talking: { seconds: 3, stillAt: 0.19, pose(t) {
    const beat = Math.abs(Math.sin((Math.PI * t) / 0.375));
    return { y: -2.2 * beat, scaleY: 1 + 0.035 * beat, scaleX: 1 - 0.02 * beat, lookX: 3 * sine(t, 3), lookY: -1,
      open: 1 - pulse(t, 1.5, 0.16), earRaiseL: 7 * beat, earRaiseR: 7 * beat, ripple: 3.5, ripplePhase: (TAU * t) / 0.75 };
  } },
  working: { seconds: 6, stillAt: 0.5, pose(t) {
    const typing = 1 - hold(t, 4, 4.2, 5.2, 5.4), up = 1 - typing, scan = sine(t, 2);
    return { eye: up > 0.5 ? "pill" : "round", lookX: 4.5 * scan * typing + 4 * up, lookY: 4 * typing - 4 * up,
      y: 1.4 * Math.abs(sine(t, 0.4)) * typing, tilt: 3 * scan * typing,
      open: 1 - pulse(t, 4.05, 0.15) - pulse(t, 5.25, 0.15),
      earRaiseL: 9 * pulse(t % 1.5, 0.2, 0.2), earRaiseR: 9 * pulse(t % 1.5, 0.9, 0.2), ripple: 2.5 + 3.5 * typing, ripplePhase: (TAU * t) / 0.6 };
  } },
  needsYou: { seconds: 3, stillAt: 1.6, pose(t) {
    const side = hold(t, 0.05, 0.3, 0.8, 0.95), tight = hold(t, 0.9, 1.05, 2.25, 2.4);
    return { lookX: 6 * side, eye: tight > 0.5 ? "squeeze" : "pill", open: 1 - pulse(t, 2.35, 0.2),
      x: 1.3 * sine(t, 0.12) * tight, scaleX: 1 - 0.05 * tight, scaleY: 1 - 0.05 * tight,
      earRaiseL: -12 * tight, earRaiseR: -12 * tight, ripplePhase: (TAU * t) / 3 };
  } },
  finished: { seconds: 4, stillAt: 0.75, pose(t) {
    const crouch = pulse(t, 0.2, 0.3) + 0.8 * pulse(t, 1.05, 0.25) + 0.5 * pulse(t, 1.9, 0.2);
    const air = pulse(t, 0.45, 0.6), air2 = pulse(t, 1.4, 0.5);
    const sway = Math.sin(TAU * (t - 2.1)) * hold(t, 2.1, 2.3, 3.3, 3.9);
    return { eye: t > 0.15 && t < 3.85 ? "happy" : "pill", y: -18 * air - 9 * air2, tilt: 6 * sway,
      scaleY: 1 - 0.13 * crouch + 0.08 * air + 0.04 * air2, scaleX: 1 + 0.1 * crouch - 0.05 * air - 0.03 * air2,
      earRaiseL: 26 * air + 14 * air2 + 5 * sway, earRaiseR: 26 * air + 14 * air2 - 5 * sway, ripple: 2.5 + 3 * (air + air2), ripplePhase: (TAU * t) / 0.8 };
  } },
  failed: { seconds: 3, stillAt: 1.6, pose(t) {
    const slump = hold(t, 0.2, 0.8, 2.6, 3);
    return { x: 3 * sine(t, 0.16) * (1 - clamp01(t / 0.5)), eye: slump > 0.4 ? "sad" : "pill",
      scaleY: 1 - 0.1 * slump, scaleX: 1 + 0.06 * slump, earRaiseL: -24 * slump, earRaiseR: -24 * slump, ripple: 1, open: 1 - pulse(t, 0.25, 0.15) };
  } },
  chilling: { seconds: 6, stillAt: 3.6, pose(t) {
    const calm = hold(t, 1.4, 2.3, 5.2, 5.6), b = sine(t, 3);
    const settle = 6 * pulse(t, 2.3, 0.35) - 10 * pulse(t, 5.6, 0.3);
    return { eye: calm > 0.6 ? "sleepy" : "pill", open: 1 - pulse(t, 0.7, 0.15) - pulse(t, 1.85, 0.2) - pulse(t, 5.35, 0.2),
      earRaiseL: -50 * calm + settle, earRaiseR: -50 * calm + settle, scaleY: 1 - 0.035 * calm + 0.02 * b, scaleX: 1 + 0.03 * calm - 0.012 * b, ripple: 1.5, ripplePhase: (TAU * t) / 3 };
  } },
  chilled: { seconds: 6, stillAt: 2, pose(t) {
    const b = sine(t, 3);
    return { eye: "sleepy", open: 1 - pulse(t, 4.2, 0.22), earRaiseL: -50 + 1.5 * b, earRaiseR: -50 + 1.5 * b,
      scaleY: 0.965 + 0.02 * b, scaleX: 1.03 - 0.012 * b, ripple: 1.5, ripplePhase: (TAU * t) / 3 };
  } },
  petted: { seconds: 3, stillAt: 1.4, pose(t) {
    const touch = hold(t, 0.3, 0.55, 2.3, 2.5), stroke = Math.sin((TAU * (t - 0.5)) / 0.9) * touch;
    const spring = 12 * pulse(t, 2.5, 0.3);
    return { eye: touch > 0.5 ? "happy" : "pill", open: 1 - pulse(t, 0.4, 0.15), earRaiseL: -52 * touch + spring, earRaiseR: -52 * touch + spring,
      scaleY: 1 - 0.07 * touch, scaleX: 1 + 0.045 * touch, tilt: 3.5 * stroke, ripple: 2, ripplePhase: (TAU * t) / 1.5 };
  } },
  sleeping: { seconds: 4, stillAt: 1, pose(t) {
    const b = sine(t, 4);
    return { eye: "sleepy", scaleY: 0.97 + 0.045 * b, scaleX: 1.02 - 0.03 * b, earRaiseL: -18 + 3 * b, earRaiseR: -18 + 3 * b, ripple: 0.8, ripplePhase: (TAU * t) / 4 };
  } },
  listening: { seconds: 4, stillAt: 0.6, pose(t) {
    const b = sine(t, 4), perk = hold(t, 0, 0.3, 3.7, 4);
    return { lookY: -2.5 * perk, scaleY: 1 + 0.02 * perk + 0.01 * b, scaleX: 1 - 0.012 * perk, open: 1 - pulse(t, 2.2, 0.16),
      earRaiseL: 12 * perk + 8 * pulse(t, 1.1, 0.22), earRaiseR: 12 * perk + 8 * pulse(t, 2.9, 0.22), ripple: 1.8, ripplePhase: (TAU * t) / 4 };
  } },
  searching: { seconds: 4, stillAt: 1, pose(t) {
    const scan = sine(t, 4), peer = Math.abs(scan);
    return { eye: "round", lookX: 7 * scan, lookY: -1, x: 2 * scan, open: 1 - pulse(t, 2, 0.15),
      earRaiseL: 10 * clamp01(-scan) + 4, earRaiseR: 10 * clamp01(scan) + 4, scaleY: 1 + 0.015 * peer, ripple: 3, ripplePhase: (TAU * t) / 1.3 };
  } },
  reading: { seconds: 4, stillAt: 0.9, pose(t) {
    const line = (t % 2) / 2, across = seg(line, 0, 0.85) - seg(line, 0.85, 1);
    return { lookX: -5 + 10 * across, lookY: 3.5, open: 1 - pulse(t, 1.75, 0.15) - pulse(t, 3.75, 0.15),
      earRaiseL: 5, earRaiseR: 5 + 7 * pulse(t, 2.6, 0.22), scaleY: 1 + 0.012 * sine(t, 4), ripple: 1.8, ripplePhase: (TAU * t) / 2 };
  } },
  waiting: { seconds: 6, stillAt: 0, pose(t) {
    const b = sine(t, 3), glance = hold(t, 1.2, 1.5, 2.3, 2.6) - hold(t, 3.6, 3.9, 4.7, 5);
    return { lookX: 5 * glance, scaleY: 1 + 0.016 * b, scaleX: 1 - 0.01 * b, open: 1 - pulse(t, 0.6, 0.16) - pulse(t, 3.1, 0.28) - pulse(t, 5.4, 0.16),
      earRaiseL: -10 + 6 * pulse(t, 2.9, 0.25), earRaiseR: -10 + 6 * pulse(t, 5.2, 0.25), ripple: 1.5, ripplePhase: (TAU * t) / 3 };
  } },
  waking: { seconds: 4, stillAt: 1.5, pose(t) {
    const up = seg(t, 0.3, 1.1), stretch = pulse(t, 1, 0.7), b = sine(t, 4);
    return { eye: up > 0.5 ? "pill" : "sleepy", open: 1 - pulse(t, 0.55, 0.3) - pulse(t, 2.2, 0.16),
      earRaiseL: -18 * (1 - up) + 20 * stretch, earRaiseR: -18 * (1 - up) + 20 * stretch,
      scaleY: 0.97 + 0.03 * up + 0.07 * stretch + 0.012 * b * up, scaleX: 1.02 - 0.02 * up - 0.04 * stretch, ripple: 0.8 + 1.7 * up, ripplePhase: (TAU * t) / 3 };
  } },
  happy: { seconds: 3, stillAt: 0.4, pose(t) {
    const bounce = Math.abs(sine(t, 1.5));
    return { eye: "happy", y: -3 * bounce, scaleY: 1 + 0.03 * bounce, scaleX: 1 - 0.018 * bounce,
      earRaiseL: 10 * bounce, earRaiseR: 10 * bounce, ripple: 3, ripplePhase: (TAU * t) / 1 };
  } },
  excited: { seconds: 2, stillAt: 0.25, pose(t) {
    const hop = Math.abs(sine(t, 1)), land = pulse(t % 0.5, 0, 0.12);
    return { eye: "happy", y: -9 * hop, scaleY: 1 + 0.06 * hop - 0.07 * land, scaleX: 1 - 0.04 * hop + 0.05 * land,
      earRaiseL: 22 * hop, earRaiseR: 22 * hop, ripple: 2.5 + 3 * hop, ripplePhase: (TAU * t) / 0.5 };
  } },
  laughing: { seconds: 2, stillAt: 0.1, pose(t) {
    const shake = Math.abs(sine(t, 0.4)), lean = sine(t, 2);
    return { eye: "happy", y: 2.5 * shake, scaleY: 1 - 0.045 * shake, scaleX: 1 + 0.03 * shake, tilt: 2.5 * lean,
      earRaiseL: -8 + 10 * shake, earRaiseR: -8 + 10 * shake, ripple: 4, ripplePhase: (TAU * t) / 0.4 };
  } },
  proud: { seconds: 4, stillAt: 1.5, pose(t) {
    const tall = hold(t, 0, 0.5, 3.5, 4), b = sine(t, 4);
    return { eye: tall > 0.5 ? "happy" : "pill", lookY: -2 * tall, scaleY: 1 + 0.055 * tall + 0.012 * b, scaleX: 1 - 0.03 * tall,
      earRaiseL: 16 * tall, earRaiseR: 16 * tall, ripple: 2, ripplePhase: (TAU * t) / 4 };
  } },
  curious: { seconds: 4, stillAt: 1, pose(t) {
    const lean = hold(t, 0, 0.4, 1.7, 2.1) - hold(t, 2, 2.4, 3.6, 4);
    return { eye: "round", lookX: 5.5 * lean, lookY: -3 * Math.abs(lean), x: 1.5 * lean, open: 1 - pulse(t, 1.9, 0.16) - pulse(t, 3.9, 0.1),
      earRaiseL: 14 * clamp01(-lean) - 10 * clamp01(lean), earRaiseR: 14 * clamp01(lean) - 10 * clamp01(-lean), scaleY: 1 + 0.02 * Math.abs(lean), ripple: 2.5, ripplePhase: (TAU * t) / 2 };
  } },
  playful: { seconds: 2, stillAt: 0, pose(t) {
    const sway = sine(t, 2), hop = Math.abs(sine(t, 2));
    return { eye: "happy", tilt: 6 * sway, x: 3 * sway, y: -4 * hop, scaleY: 1 + 0.03 * hop,
      earRaiseL: 12 * clamp01(-sway) + 4, earRaiseR: 12 * clamp01(sway) + 4, ripple: 4, ripplePhase: (TAU * t) / 0.5 };
  } },
  shy: { seconds: 4, stillAt: 1.6, pose(t) {
    const hide = hold(t, 0, 0.5, 3.4, 4), peek = hold(t, 1.9, 2.1, 2.6, 2.8);
    return { lookX: -5 * hide + 5 * peek, lookY: 4 * hide - 4 * peek, open: 1 - 0.35 * hide * (1 - peek) - pulse(t, 3, 0.16),
      scaleY: 1 - 0.05 * hide, scaleX: 1 - 0.03 * hide, earRaiseL: -34 * hide, earRaiseR: -34 * hide, ripple: 1.2, ripplePhase: (TAU * t) / 4 };
  } },
  surprised: { seconds: 3, stillAt: 0.5, pose(t) {
    const jolt = pulse(t, 0, 0.35), wide = hold(t, 0.05, 0.2, 2.5, 2.9);
    return { eye: wide > 0.5 ? "round" : "pill", y: -7 * jolt, scaleY: 1 + 0.08 * jolt + 0.02 * wide, scaleX: 1 - 0.05 * jolt,
      open: 1 - pulse(t, 2.6, 0.2), earRaiseL: 24 * wide + 6 * jolt, earRaiseR: 24 * wide + 6 * jolt, ripple: 2.5 + 3 * jolt, ripplePhase: (TAU * t) / 1.5 };
  } },
  suspicious: { seconds: 4, stillAt: 1.2, pose(t) {
    const glance = hold(t, 0.5, 0.8, 1.9, 2.2) - hold(t, 2.4, 2.7, 3.4, 3.7);
    return { eye: "sleepy", lookX: 6 * glance, x: 1.2 * glance, earRaiseL: 10 + 8 * clamp01(-glance), earRaiseR: 10 + 8 * clamp01(glance),
      scaleY: 0.99 + 0.01 * sine(t, 4), ripple: 1.2, ripplePhase: (TAU * t) / 4 };
  } },
  angry: { seconds: 2.5, stillAt: 1, pose(t) {
    const fume = hold(t, 0, 0.2, 2.2, 2.5), shake = sine(t, 0.1) * (1 - seg(t, 0.15, 0.6)), huff = pulse(t, 1.4, 0.35);
    return { eye: fume > 0.5 ? "angry" : "pill", lookY: 1 * fume, x: 1.6 * shake * fume, scaleY: 1 - 0.03 * fume + 0.03 * huff, scaleX: 1 + 0.02 * fume - 0.015 * huff,
      earRaiseL: 14 * fume + 6 * huff, earRaiseR: 14 * fume + 6 * huff, ripple: 3, ripplePhase: (TAU * t) / 0.5 };
  } },
  confused: { seconds: 4, stillAt: 2, pose(t) {
    const tip = sine(t, 4), left = clamp01(-tip), right = clamp01(tip);
    return { eye: "round", lookX: 4 * tip, lookY: -2, tilt: 4 * tip, open: 1 - pulse(t, 0.9, 0.15) - pulse(t, 2.9, 0.15),
      earRaiseL: 12 * left - 16 * right, earRaiseR: 12 * right - 16 * left, ripple: 2, ripplePhase: (TAU * t) / 2 };
  } },
  sad: { seconds: 4, stillAt: 1.5, pose(t) {
    const slump = hold(t, 0, 0.6, 3.5, 4), sigh = pulse(t, 1.8, 0.9);
    return { eye: slump > 0.4 ? "sad" : "pill", scaleY: 1 - 0.09 * slump + 0.025 * sigh, scaleX: 1 + 0.05 * slump - 0.015 * sigh,
      earRaiseL: -24 * slump - 4 * sigh, earRaiseR: -24 * slump - 4 * sigh, ripple: 1, ripplePhase: (TAU * t) / 4 };
  } },
  drowsy: { seconds: 6, stillAt: 2.4, pose(t) {
    const nod = hold(t, 0.8, 2, 4.4, 4.7), b = sine(t, 3);
    return { eye: nod > 0.55 ? "sleepy" : "pill", open: 1 - 0.4 * seg(t, 0, 0.8) * (1 - seg(t, 4.7, 5)) - pulse(t, 5.3, 0.2),
      y: 2.5 * nod, earRaiseL: -30 * nod + 8 * pulse(t, 4.4, 0.3), earRaiseR: -30 * nod + 8 * pulse(t, 4.4, 0.3),
      scaleY: 1 - 0.03 * nod + 0.015 * b, scaleX: 1 + 0.02 * nod - 0.01 * b, ripple: 1.2, ripplePhase: (TAU * t) / 3 };
  } },
  bored: { seconds: 6, stillAt: 2, pose(t) {
    const away = hold(t, 0.6, 1.1, 4.6, 5.1), sigh = pulse(t, 2.6, 1.2);
    return { eye: away > 0.5 ? "sleepy" : "pill", lookX: 5 * away, open: 1 - pulse(t, 0.3, 0.16) - pulse(t, 5.4, 0.16),
      scaleY: 1 - 0.03 * away + 0.035 * sigh, scaleX: 1 + 0.02 * away - 0.02 * sigh, earRaiseL: -20 * away, earRaiseR: -20 * away - 5 * sigh, ripple: 1, ripplePhase: (TAU * t) / 6 };
  } },
  scared: { seconds: 2, stillAt: 0.6, pose(t) {
    const fear = hold(t, 0, 0.2, 1.75, 2);
    return { eye: fear > 0.5 ? "round" : "pill", lookY: -1.5 * fear, x: 1.5 * sine(t, 0.1) * fear, scaleY: 1 - 0.07 * fear, scaleX: 1 - 0.05 * fear,
      earRaiseL: -30 * fear, earRaiseR: -30 * fear, ripple: 4.5, ripplePhase: (TAU * t) / 0.25 };
  } },
  approving: { seconds: 3, stillAt: 0.5, pose(t) {
    const nod = pulse(t, 0.3, 0.4) + pulse(t, 0.9, 0.4), glad = hold(t, 0.1, 0.3, 2.4, 2.8);
    return { eye: glad > 0.5 ? "happy" : "pill", y: 3.5 * nod, lookY: 2 * nod, scaleY: 1 - 0.05 * nod, scaleX: 1 + 0.03 * nod,
      earRaiseL: 8 * glad - 10 * nod, earRaiseR: 8 * glad - 10 * nod, ripplePhase: (TAU * t) / 3 };
  } },
  spawning: { seconds: 3, stillAt: 1.2, pose(t) {
    const grown = seg(t, 0, 0.45), pop = pulse(t, 0.35, 0.4), glad = hold(t, 0.4, 0.6, 2.5, 2.9);
    return { eye: glad > 0.5 ? "happy" : "pill", scaleX: 0.55 + 0.45 * grown - 0.04 * pop, scaleY: 0.55 + 0.45 * grown + 0.09 * pop, y: -5 * pop,
      earRaiseL: -40 * (1 - grown) + 22 * pop, earRaiseR: -40 * (1 - grown) + 22 * pop, ripple: 2.5 + 3 * pop, ripplePhase: (TAU * t) / 1.5 };
  } },
  logo: { seconds: 1, stillAt: 0, pose: () => ({}) },
} as const satisfies Record<string, TakoMotion>;

export type TakoMotionName = keyof typeof MOTIONS;
export const TAKO_MOTIONS = Object.keys(MOTIONS) as TakoMotionName[];

export const MOTION_OF: Record<MarkState, TakoMotionName> = {
  idle: "idle", listening: "listening", thinking: "thinking", streaming: "talking", searching: "searching",
  reading: "reading", working: "working", coding: "working", running: "working", computing: "thinking",
  controlling: "working", waiting: "waiting", blocked: "needsYou", finished: "finished", failed: "failed",
  sleeping: "sleeping", waking: "waking", happy: "happy", excited: "excited", laughing: "laughing", proud: "proud",
  curious: "curious", playful: "playful", shy: "shy", surprised: "surprised", suspicious: "suspicious", angry: "angry",
  confused: "confused", sad: "sad", drowsy: "drowsy", bored: "bored", scared: "scared", celebrate: "finished",
  approving: "approving", orbit: "thinking", radar: "searching", progress: "working", spawning: "spawning",
  loading: "thinking", dictating: "listening", sending: "working", receiving: "listening", uploading: "working",
  writing: "working", alerting: "needsYou", bouncing: "excited", "powering-down": "drowsy", humming: "happy",
  notifying: "happy", dragging: "surprised", logo: "logo", showcase: "happy", turntable: "idle",
};

export const DOTS_MIN_PX = 28;

export function takoMotion(state: string | null | undefined, dotsShown: boolean): TakoMotionName {
  const named = state && Object.hasOwn(MOTION_OF, state) ? MOTION_OF[state as MarkState]
    : state && Object.hasOwn(MOTIONS, state) ? state as TakoMotionName : "idle";
  return named === "thinking" && !dotsShown ? "pondering" : named;
}

const wrap = (t: number, seconds: number) => ((t % seconds) + seconds) % seconds;

const BLINK_REACH_SECONDS = 0.09;
const BLINK_STEPS = 6;

function opennessAcrossEyeChange(eyeAt: (t: number) => TakoEye, t: number): number {
  const here = eyeAt(t);
  for (let step = 1; step <= BLINK_STEPS; step++) {
    const d = (BLINK_REACH_SECONDS * step) / BLINK_STEPS;
    if (eyeAt(t - d) !== here || eyeAt(t + d) !== here) return (step - 1) / BLINK_STEPS;
  }
  return 1;
}

export function poseAt(motion: TakoMotionName, t: number): TakoPose {
  const m: TakoMotion = MOTIONS[motion], local = wrap(t, m.seconds);
  const pose = { ...REST, ...m.pose(local) };
  pose.open = Math.min(pose.open, opennessAcrossEyeChange((s) => m.pose(wrap(s, m.seconds)).eye ?? REST.eye, local));
  return pose;
}

export const stillPose = (motion: TakoMotionName): TakoPose => poseAt(motion, MOTIONS[motion].stillAt);

function ripplePhaseRate(motion: TakoMotionName, t: number): number {
  const m: TakoMotion = MOTIONS[motion], at = Math.min(wrap(t, m.seconds), m.seconds - 0.002), step = 0.001;
  return ((m.pose(at + step).ripplePhase ?? 0) - (m.pose(at).ripplePhase ?? 0)) / step;
}

interface TakoReaction { seconds: number; delta(t: number): Partial<TakoPose> }

const hop = (height: number, glad: boolean): TakoReaction => ({ seconds: 0.7, delta(t) {
  const crouch = pulse(t, 0, 0.2), air = pulse(t, 0.15, 0.45), land = pulse(t, 0.58, 0.12);
  return { y: -height * air, scaleY: -0.1 * crouch + 0.06 * air - 0.05 * land, scaleX: 0.07 * crouch - 0.04 * air + 0.04 * land,
    earRaiseL: 1.6 * height * air, earRaiseR: 1.6 * height * air, ripple: 2.5 * air, ...(glad && t > 0.1 && t < 0.62 ? { eye: "happy" as const } : {}) };
} });

const REACTIONS: Record<MarkReaction, TakoReaction> = {
  hop: hop(10, false),
  open: hop(8, false),
  cheer: hop(16, true),
  greet: { seconds: 1, delta(t) {
    return { earRaiseR: 26 * (pulse(t, 0.1, 0.3) + pulse(t, 0.45, 0.3)), earRaiseL: -6 * pulse(t, 0.1, 0.65), lookX: 2.5 * pulse(t, 0, 1), ...(t > 0.1 && t < 0.85 ? { eye: "happy" as const } : {}) };
  } },
  startle: { seconds: 0.7, delta(t) {
    const jolt = pulse(t, 0, 0.3), wide = hold(t, 0, 0.08, 0.5, 0.7);
    return { y: -4 * jolt, scaleY: 0.07 * jolt, scaleX: -0.05 * jolt, earRaiseL: 22 * wide, earRaiseR: 22 * wide, ...(wide > 0.5 ? { eye: "round" as const } : {}) };
  } },
  nod: { seconds: 0.8, delta(t) {
    const nod = pulse(t, 0, 0.4) + pulse(t, 0.4, 0.4);
    return { y: 3 * nod, lookY: 2 * nod, scaleY: -0.045 * nod, scaleX: 0.03 * nod, earRaiseL: -8 * nod, earRaiseR: -8 * nod };
  } },
  spin: { seconds: 0.9, delta(t) {
    const fade = 1 - seg(t, 0.2, 0.9), sway = Math.sin((TAU * t) / 0.45) * fade;
    return { tilt: 9 * sway, x: 3 * sway, earRaiseL: -10 * sway, earRaiseR: 10 * sway, ripple: 2 * fade };
  } },
  wiggle: { seconds: 0.7, delta(t) {
    const fade = 1 - seg(t, 0.1, 0.7), shake = Math.sin((TAU * t) / 0.18) * fade;
    return { x: 3 * shake, tilt: 2.5 * shake, earRaiseL: 8 * Math.abs(shake), earRaiseR: 8 * Math.abs(shake), ripple: 2.5 * fade };
  } },
  lookAround: { seconds: 1.4, delta(t) {
    const side = hold(t, 0, 0.2, 0.55, 0.75) - hold(t, 0.65, 0.85, 1.2, 1.4);
    return { lookX: -6 * side, earRaiseL: 9 * clamp01(side), earRaiseR: 9 * clamp01(-side) };
  } },
  tap: { seconds: 0.8, delta(t) {
    const press = pulse(t, 0, 0.5), spring = pulse(t, 0.5, 0.3);
    return { scaleY: -0.08 * press + 0.03 * spring, scaleX: 0.05 * press - 0.02 * spring, earRaiseL: -40 * press + 10 * spring, earRaiseR: -40 * press + 10 * spring,
      ...(t > 0.08 && t < 0.6 ? { eye: "happy" as const } : {}) };
  } },
};

const ADDED = ["x", "y", "tilt", "scaleX", "scaleY", "lookX", "lookY", "earRaiseL", "earRaiseR", "ripple"] as const;

function withReaction(pose: TakoPose, kind: MarkReaction, t: number): TakoPose {
  const reaction = REACTIONS[kind], delta = reaction.delta(t), out = { ...pose };
  for (const key of ADDED) out[key] += delta[key] ?? 0;
  if (delta.eye) out.eye = delta.eye;
  out.open = Math.min(out.open, opennessAcrossEyeChange((s) => reaction.delta(s).eye ?? pose.eye, t));
  return out;
}

export const BRIDGE_SECONDS = 0.35;
const BRIDGED = ["x", "y", "tilt", "scaleX", "scaleY", "lookX", "lookY", "earRaiseL", "earRaiseR", "ripple", "dots"] as const;

export function bridged(from: TakoPose, to: TakoPose, progress: number): TakoPose {
  if (progress >= 1) return to;
  const k = ease(clamp01(progress)), out = { ...to };
  for (const key of BRIDGED) out[key] = from[key] + (to[key] - from[key]) * k;
  if (from.eye !== to.eye) {
    out.eye = progress < 0.5 ? from.eye : to.eye;
    out.open = Math.min(to.open, Math.abs(2 * progress - 1));
  } else out.open = from.open + (to.open - from.open) * k;
  return out;
}

const GAZE_REACH = { x: 6, y: 4 };
const GAZE_SETTLE_SECONDS = 0.12;

export class TakoPlayer {
  private motion: TakoMotionName;
  private startedAt: number;
  private lastAt: number;
  private bridgeFrom: TakoPose | null = null;
  private reaction: { kind: MarkReaction; startedAt: number } | null = null;
  private ripplePhase = 0;
  private gazeHold = 0;
  private gazeLook = { x: 0, y: 0 };
  private shown: TakoPose;

  constructor(motion: TakoMotionName, now: number) {
    this.motion = motion;
    this.startedAt = now;
    this.lastAt = now;
    this.shown = poseAt(motion, 0);
  }

  get playing(): TakoMotionName {
    return this.motion;
  }

  play(motion: TakoMotionName, now: number): void {
    if (motion === this.motion) return;
    this.bridgeFrom = this.shown;
    this.motion = motion;
    this.startedAt = now;
  }

  react(kind: MarkReaction, now: number): void {
    this.reaction = { kind, startedAt: now };
  }

  frame(now: number, gaze: MarkGaze | null = null): TakoPose {
    const t = now - this.startedAt, dt = Math.max(0, now - this.lastAt);
    this.lastAt = now;
    this.ripplePhase += ripplePhaseRate(this.motion, t) * dt;
    let pose = poseAt(this.motion, t);
    if (this.bridgeFrom && t < BRIDGE_SECONDS) pose = bridged(this.bridgeFrom, pose, t / BRIDGE_SECONDS);
    else this.bridgeFrom = null;
    if (this.reaction) {
      const since = now - this.reaction.startedAt;
      if (since < REACTIONS[this.reaction.kind].seconds) pose = withReaction(pose, this.reaction.kind, since);
      else this.reaction = null;
    }
    const settle = 1 - Math.exp(-dt / GAZE_SETTLE_SECONDS);
    this.gazeHold += ((gaze ? 1 : 0) - this.gazeHold) * settle;
    if (gaze) {
      this.gazeLook.x += (gaze.x * GAZE_REACH.x - this.gazeLook.x) * settle;
      this.gazeLook.y += (gaze.y * GAZE_REACH.y - this.gazeLook.y) * settle;
    }
    pose = {
      ...pose,
      lookX: pose.lookX + (this.gazeLook.x - pose.lookX) * this.gazeHold,
      lookY: pose.lookY + (this.gazeLook.y - pose.lookY) * this.gazeHold,
      ripplePhase: this.ripplePhase,
    };
    this.shown = pose;
    return pose;
  }
}
