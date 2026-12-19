export const TAKO_VIEWBOX = "-40 -43 80 80";
export const TAKO_BODY = "M 34 22 q -8.5 12 -17 0 q -8.5 12 -17 0 q -8.5 12 -17 0 q -8.5 12 -17 0 C -41 -8 -25 -31 0 -31 C 25 -31 41 -8 34 22 Z";
const EARS = `<ellipse cx="-25" cy="-25" rx="13.5" ry="8.5" transform="rotate(32 -25 -25)"/><ellipse cx="25" cy="-25" rx="13.5" ry="8.5" transform="rotate(-32 25 -25)"/>`;
const EYES = `<rect x="-15" y="-10" width="7" height="16" rx="3.5"/><rect x="8" y="-10" width="7" height="16" rx="3.5"/>`;

export function takoStillSvg({ ink, eyes = "#fff", size, className = "", eyesClass = "" }) {
  return `<svg${className ? ` class="${className}"` : ""} width="${size}" height="${size}" viewBox="${TAKO_VIEWBOX}" overflow="visible" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">`
    + `<g fill="${ink}"><path d="${TAKO_BODY}"/>${EARS}</g><g${eyesClass ? ` class="${eyesClass}"` : ""} fill="${eyes}">${EYES}</g></svg>`;
}

/** Paints the tako into a 2D canvas already scaled to tako units with (0, 0) at the face. Stringified into pages that
 * run apart from the app, so it uses nothing from outside its own body. `pose` null paints the silhouette alone. */
export function paintTako(g, body, ink, eyes, pose) {
  g.fillStyle = ink;
  g.fill(new Path2D(body));
  for (const side of [-1, 1]) {
    g.beginPath();
    g.ellipse(side * 25, -25, 13.5, 8.5, (-side * 32 * Math.PI) / 180, 0, Math.PI * 2);
    g.fill();
  }
  if (!pose) return;
  g.fillStyle = eyes;
  g.strokeStyle = eyes;
  for (const side of [-1, 1]) {
    const x = side * 11.5;
    g.beginPath();
    if (pose === "happy") {
      g.lineWidth = 5.5;
      g.lineCap = "round";
      g.moveTo(x - 6.5, 1);
      g.quadraticCurveTo(x, -10, x + 6.5, 1);
      g.stroke();
    } else if (pose === "working") {
      g.roundRect(x + 3 - 5, -2 - 5.25, 10, 10.5, 5);
      g.fill();
    } else {
      g.roundRect(x - 3.5, (pose === "thinking" ? -6 : -2) - 8, 7, 16, 3.5);
      g.fill();
    }
  }
}
