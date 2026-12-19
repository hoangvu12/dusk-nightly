import type { TakoLookId } from "../../shared/tako-looks.ts";

const P = (d: string, extra = "") => `<path d="${d}"${extra}/>`;
const S = (d: string, w = 4.5) => `<path d="${d}" fill="none" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const C = (x: number | string, y: number | string, r: number) => `<circle cx="${x}" cy="${y}" r="${r}"/>`;
const E = (x: number, y: number, rx: number, ry: number, rot = 0) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}"${rot ? ` transform="rotate(${rot} ${x} ${y})"` : ""}/>`;
const R = (x: number, y: number, w: number, h: number, r = 2) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/>`;
const ring = (x: number, y: number, rx: number, ry: number, w: number, rot = 0) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="none" stroke-width="${w}"${rot ? ` transform="rotate(${rot} ${x} ${y})"` : ""}/>`;
const both = (f: (side: number) => string) => f(-1) + f(1);
const JOIN = ' stroke-width="2" stroke-linejoin="round"';
const brim = (half: number, y: number, lift = 3.2) => `M ${-half} ${y} Q 0 ${y - lift} ${half} ${y}`;

function star(cx: number, cy: number, outer: number, inner: number) {
  const points = Array.from({ length: 10 }, (_, i) => {
    const a = (Math.PI * i) / 5 - Math.PI / 2, r = i % 2 ? inner : outer;
    return `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
  });
  return P(`M ${points.join(" L ")} Z`, ' stroke-width="2.5" stroke-linejoin="round"');
}

const petals = Array.from({ length: 5 }, (_, i) => {
  const a = (Math.PI * 2 * i) / 5 - Math.PI / 2;
  return C((6.5 * Math.cos(a)).toFixed(2), (-46 + 6.5 * Math.sin(a)).toFixed(2), 5);
}).join("");

interface TakoLook { ink: string; brim?: string }

export const TAKO_LOOKS: Record<Exclude<TakoLookId, "shades">, TakoLook> = {
  plain: { ink: "" },
  halo: { ink: ring(0, -46, 14, 5, 4.5) },
  "top-hat": { ink: R(-11.5, -56, 23, 27, 2.5) + R(-19.5, -33.5, 39, 6.5, 3.25), brim: brim(18.5, -24.6) },
  bowler: { ink: P("M -13.5 -31 Q -13.5 -52 0 -52 Q 13.5 -52 13.5 -31 Z") + R(-20.5, -33.5, 41, 6.2, 3.1), brim: brim(19.5, -24.8) },
  cowboy: { ink: P("M -11.5 -30 Q -13.5 -52 -3.5 -49 Q 0 -47 3.5 -49 Q 13.5 -52 11.5 -30 Z") + S("M -27 -37 Q 0 -24 27 -37", 6), brim: "M -19 -28.6 Q 0 -20.4 19 -28.6" },
  "party-hat": { ink: P("M -13.5 -28 L 1 -58 L 14.5 -28 Z") + C(1, -59, 4.5), brim: brim(13.5, -25.6, 3.4) },
  wizard: { ink: P("M -13 -31 L 0 -61 Q 6 -69 13 -61 L 7 -58 L 13 -31 Z") + R(-22.5, -34, 45, 6.5, 3.25), brim: brim(21, -25) },
  santa: { ink: P("M -13.5 -30 L -3 -50 Q 6 -61 16 -52 L 21 -44 L 10 -46 L 13.5 -30 Z", JOIN) + C(21, -42, 5.2) + R(-16.5, -34.5, 33, 7.5, 3.75), brim: brim(15.5, -24.6) },
  beanie: { ink: P("M -16.5 -27 Q -16.5 -49 0 -49 Q 16.5 -49 16.5 -27 Z") + C(0, -51, 5.5), brim: brim(15.5, -26.4, 3.6) },
  chef: { ink: R(-12.5, -39, 25, 13, 2) + C(-9, -42.5, 8) + C(0, -47, 9) + C(9, -42.5, 8), brim: brim(13.5, -25.4, 3.4) },
  crown: { ink: P("M -15 -28 L -17 -45 L -8 -37.5 L 0 -49 L 8 -37.5 L 17 -45 L 15 -28 Z", ' stroke-width="2.6" stroke-linejoin="round"'), brim: brim(14.5, -25.6, 3.4) },
  tiara: { ink: P("M -13 -28 L -10.5 -40 L -5 -33.5 L 0 -44 L 5 -33.5 L 10.5 -40 L 13 -28 Z", JOIN), brim: "M -12.5 -25.6 Q 0 -29 12.5 -25.6" },
  "grad-cap": { ink: P("M -23 -39 L 0 -48 L 23 -39 L 0 -30 Z", JOIN) + S("M 3 -39 L 19 -37 L 19 -27", 2.4), brim: "M -18.5 -34.2 L 0 -26.8 L 14 -32.4" },
  beret: { ink: E(1, -32, 19, 8.5, -9) + S("M 4 -40 L 6 -46", 3.2), brim: "M -15 -24.2 Q 2 -22.4 17.5 -29.4" },
  propeller: { ink: P("M -12.5 -28 Q -12.5 -43 0 -43 Q 12.5 -43 12.5 -28 Z") + S("M 0 -43 L 0 -50", 3) + E(-8.5, -51, 8.5, 3.2, 10) + E(8.5, -51, 8.5, 3.2, -10), brim: brim(12.5, -25.8, 3.4) },
  "straw-hat": { ink: P("M -28 -33 Q -12 -40 0 -52 Q 12 -40 28 -33 Q 12 -26 0 -27.5 Q -12 -26 -28 -33 Z"), brim: "M -22 -27.4 Q -11 -23.4 0 -24.6 Q 11 -23.4 22 -27.4" },
  bow: { ink: P("M 0 -38 L -15 -48 L -15 -29 Z", JOIN) + P("M 0 -38 L 15 -48 L 15 -29 Z", JOIN) + C(0, -38, 4.5) },
  flower: { ink: S("M 0 -31 L 0 -38", 3.5) + petals + C(0, -46, 4) },
  sprout: { ink: S("M 0 -30 L 0 -43") + E(7, -47, 8, 4.5, -25) + E(-6, -46, 6.5, 4, 28) },
  leaf: { ink: P("M 0 -29 Q -15 -44 3 -60 Q 14 -45 0 -29 Z", ' transform="rotate(16 0 -29)"') },
  mushroom: { ink: P("M -19 -39 Q -19 -58 0 -58 Q 19 -58 19 -39 Q 0 -35 -19 -39 Z") + R(-5.5, -41, 11, 12, 2) },
  antenna: { ink: S("M 0 -30 L 0 -48", 3.5) + C(0, -51, 5.5) },
  feelers: { ink: both((s) => S(`M ${s * 5} -30 Q ${s * 7} -45 ${s * 13} -50`, 3) + C(s * 13.5, -51, 3.8)) },
  antlers: { ink: both((s) => S(`M ${s * 7} -29 L ${s * 11} -48 M ${s * 9.5} -41 L ${s * 3} -47 M ${s * 10.5} -45 L ${s * 17} -51`)) },
  horns: { ink: both((s) => P(`M ${s * 3} -30 Q ${s * 3} -45 ${s * 12} -52 Q ${s * 12} -40 ${s * 12} -30 Z`)) },
  unicorn: { ink: P("M -5.5 -29 L 2 -61 L 7 -29 Z", JOIN) },
  "bunny-ears": { ink: E(-7, -46, 5.5, 16, -8) + E(7, -46, 5.5, 16, 8) },
  "shark-fin": { ink: P("M -9 -29 Q -4 -49 11 -54 Q 6 -42 11 -29 Z") },
  spikes: { ink: P("M -11 -28 L -15 -42 L -8 -37 L -7 -51 L 0 -40 L 7 -51 L 8 -37 L 15 -42 L 11 -28 Z", JOIN) },
  flame: { ink: P("M 0 -28 Q -15 -36 -7 -50 Q -5 -42 0 -46 Q -3 -56 6 -63 Q 4 -52 11 -46 Q 16 -38 9 -32 Q 5 -28 0 -28 Z") },
  curl: { ink: S("M 0 -30 Q -3 -47 9 -51 Q 17 -51 14 -44", 4.2) },
  buns: { ink: C(-8, -36, 7) + C(8, -36, 7) },
  headphones: { ink: S("M -35 -4 Q -38 -47 0 -47 Q 38 -47 35 -4", 4) + R(-43, -11, 10, 21, 4.5) + R(33, -11, 10, 21, 4.5) },
  star: { ink: star(0, -44, 13, 5.6) },
  heart: { ink: P("M 0 -31 C -17 -42 -9 -55 0 -46 C 9 -55 17 -42 0 -31 Z") },
  moon: { ink: P("M 5 -60 A 13.5 13.5 0 1 0 13 -37 A 10.5 10.5 0 1 1 5 -60 Z") },
  bolt: { ink: P("M 5 -63 L -9 -44 L -1 -44 L -5 -28 L 10 -49 L 2 -49 Z", JOIN) },
  candle: { ink: R(-3.2, -46, 6.4, 17, 1.5) + P("M 0 -48 Q -5.5 -54 0 -62 Q 5.5 -54 0 -48 Z") },
  umbrella: { ink: P("M -22 -48 Q -22 -65 0 -65 Q 22 -65 22 -48 Q 16.5 -53 11 -48 Q 5.5 -53 0 -48 Q -5.5 -53 -11 -48 Q -16.5 -53 -22 -48 Z") + S("M 0 -50 L 0 -30", 3) },
  balloon: { ink: E(19, -58, 8.5, 10.5) + S("M 19 -48 Q 13 -40 7 -30", 2.2) },
  flag: { ink: S("M -3 -30 L -3 -61", 3) + P("M -3 -61 L 16 -54.5 L -3 -48 Z", JOIN) },
  wings: { ink: both((s) => P(`M ${s * 33} -7 Q ${s * 53} -20 ${s * 55} -3 Q ${s * 50} -3 ${s * 50} 3 Q ${s * 46} 3 ${s * 45} 8 Q ${s * 38} 10 ${s * 33} 6 Z`)) },
  planet: { ink: C(0, -46, 8.5) + ring(0, -46, 16, 4.2, 3, -18) },
  cloud: { ink: C(-8, -41, 7.5) + C(1, -46, 9.5) + C(10, -41, 7) + R(-14, -42, 30, 9, 4.5) },
  cherry: { ink: C(-7, -37, 6.5) + C(8, -39, 6.5) + S("M -7 -40 Q -4 -52 4 -56 Q 7 -50 8 -42", 2.6) },
  drop: { ink: P("M 0 -60 Q -11 -45 -8 -39 Q -5 -32 0 -32 Q 5 -32 8 -39 Q 11 -45 0 -60 Z") },
  note: { ink: E(-4, -35.5, 6, 4.4, -20) + S("M 1.2 -37 L 1.2 -57 Q 10 -55 12.5 -47", 3.4) },
  "wind-up-key": { ink: R(-2.2, -44, 4.4, 15, 1.5) + ring(-6.5, -49, 5, 5, 3.4) + ring(6.5, -49, 5, 5, 3.4) },
};
