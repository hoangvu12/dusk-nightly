// the Takodachi logo: a white tako on a plum tile, big, tilted and looking up; and the tako alone in one colour for trays

export const PLUM = "#604878";
export const INK = "#ffffff";

const BODY_START = [34, 22];
const WAVES = [[25.5, 34, 17, 22], [8.5, 34, 0, 22], [-8.5, 34, -17, 22], [-25.5, 34, -34, 22]];
const DOME = [[-41, -8, -25, -31, 0, -31], [25, -31, 41, -8, 34, 22]];
const EARS = [-1, 1].map((side) => ({ cx: side * 25, cy: -25, rx: 13.5, ry: 8.5, tilt: -side * 32 }));
const LOGO_EYES = [{ cx: -8.5, cy: -9, w: 7.4, h: 17 }, { cx: 14.5, cy: -9.6, w: 6.66, h: 15.3 }];
const MARK_EYES = [{ cx: -11.5, cy: -6, w: 8, h: 17 }, { cx: 11.5, cy: -6, w: 8, h: 17 }];

const n = (v) => String(+v.toFixed(3));

/** One path for the whole tako, placed by a similarity (`scale` then `rotate` degrees, then moved to x, y): body and ears
 * wind clockwise and the eyes counter-clockwise, so a non-zero fill leaves the eyes as holes where the ears overlap the body. */
function takoPath(eyes, { x = 0, y = 0, scale = 1, rotate = 0 } = {}) {
  const cos = Math.cos((rotate * Math.PI) / 180), sin = Math.sin((rotate * Math.PI) / 180);
  const p = (px, py) => `${n(x + scale * (px * cos - py * sin))} ${n(y + scale * (px * sin + py * cos))}`;
  const body = `M${p(...BODY_START)}${WAVES.map(([cx, cy, ex, ey]) => `Q${p(cx, cy)} ${p(ex, ey)}`).join("")}${DOME.map(([a, b, c, d, e, f]) => `C${p(a, b)} ${p(c, d)} ${p(e, f)}`).join("")}Z`;
  const ears = EARS.map(({ cx, cy, rx, ry, tilt }) => {
    const dx = rx * Math.cos((tilt * Math.PI) / 180), dy = rx * Math.sin((tilt * Math.PI) / 180);
    const arc = `A${n(rx * scale)} ${n(ry * scale)} ${n(tilt + rotate)} 0 1 `;
    return `M${p(cx + dx, cy + dy)}${arc}${p(cx - dx, cy - dy)}${arc}${p(cx + dx, cy + dy)}Z`;
  });
  const holes = eyes.map(({ cx, cy, w, h }) => {
    const r = w / 2, top = cy - h / 2 + r, bottom = cy + h / 2 - r;
    const arc = `A${n(r * scale)} ${n(r * scale)} 0 0 0 `;
    return `M${p(cx + r, top)}${arc}${p(cx - r, top)}L${p(cx - r, bottom)}${arc}${p(cx + r, bottom)}Z`;
  });
  return body + ears.join("") + holes.join("");
}

const TILE = { x: 66, y: 88, scale: 2.05, rotate: -9 };
// the tile's tako at 0.8 about (64, 64), moved down 6, so the ears stay inside a circle
const ROUND = { x: 65.6, y: 89.2, scale: 1.64, rotate: -9 };

/** the tako of the logo as one path in a 128 unit tile, eyes cut out; `round` is the smaller one for circle masks */
export function logoTako({ round = false, unit = 1 } = {}) {
  const place = round ? ROUND : TILE;
  return takoPath(LOGO_EYES, { x: place.x * unit, y: place.y * unit, scale: place.scale * unit, rotate: place.rotate });
}

/** the logo's art in a 128 unit tile, unclipped: the tako runs past the tile's edges */
export function logoArt({ round = false } = {}) {
  // the smaller tako leaves the tile's bottom edge, so its body is carried on below it
  const below = round ? `<rect x="-20" y="114.8" width="168" height="64" fill="${INK}"/>` : "";
  return `<rect width="128" height="128" fill="${PLUM}"/><path fill="${INK}" d="${logoTako({ round })}"/>${below}`;
}

/** the logo filling a box of `size` at (x, y), clipped to it with its corners rounded by `radius` */
export function logoTile({ size = 1024, x = 0, y = 0, radius = 0, round = false, id = "logo-tile" } = {}) {
  return `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${radius}"/></clipPath>`
    + `<g clip-path="url(#${id})"><g transform="translate(${x} ${y}) scale(${n(size / 128)})">${logoArt({ round })}</g></g>`;
}

const MARK_LEFT = -37.31, MARK_TOP = -35.16, MARK_BOTTOM = 28;

/** the whole tako upright as one path, `width` wide and centred on (cx, cy), eyes cut out: trays and Android's one-colour icons */
export function markPath({ cx, cy, width }) {
  const scale = width / (-2 * MARK_LEFT);
  return takoPath(MARK_EYES, { x: cx, y: cy - scale * ((MARK_TOP + MARK_BOTTOM) / 2), scale });
}

export const svg = (w, h, inner, extra = "") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"${extra}>${inner}</svg>`;
