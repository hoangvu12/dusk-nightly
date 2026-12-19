// node scripts/make-brand-icons.mjs: the desktop, tray and web icons from build/logo.mjs. macOS only (sips, iconutil)
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

import { INK, logoTako, logoTile, markPath, PLUM, svg } from "../build/logo.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

const png = (source, size) => new Resvg(source, { fitTo: { mode: "width", value: size } }).render().asPng();

function write(path, bytes) {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, bytes);
  console.log(path);
}

// apple's macOS icon grid: the artwork is an 824 px rounded square centred in 1024
const MAC = svg(1024, 1024, `<title>Takodachi</title>${logoTile({ size: 824, x: 100, y: 100, radius: 185 })}`);
const FULL = svg(1024, 1024, logoTile());
const FAVICON = svg(32, 32, `<title>Takodachi</title>${logoTile({ size: 32, radius: 4 })}`);

write("build/icon.svg", `${MAC}\n`);
write("build/icon-1024.png", png(MAC, 1024));
write("electron/resources/app-icon.png", png(MAC, 1024));

const iconset = join(root, "build/icon.iconset");
for (const base of [16, 32, 64, 128, 256, 512]) {
  write(`build/icon.iconset/icon_${base}x${base}.png`, png(MAC, base));
  write(`build/icon.iconset/icon_${base}x${base}@2x.png`, png(MAC, base * 2));
}
execFileSync("iconutil", ["-c", "icns", iconset, "-o", join(root, "build/icon.icns")]);
console.log("build/icon.icns");

// an Icon Composer document (macOS 26+): the system masks the full-bleed layers into its own squircle and draws the dark,
// tinted and clear appearances from them; build/icon.icns stays as the icon on older macOS and on the dmg volume
write("build/icon.icon/Assets/tako.svg", `${svg(1024, 1024, `<path fill="${INK}" d="${logoTako({ unit: 8 })}"/>`)}\n`);
const group = (name, images, shadow) => ({
  layers: [{ glass: false, "image-name-specializations": images, name }],
  name,
  shadow: { kind: shadow, opacity: 0.5 },
  specular: false,
  translucency: { enabled: false, value: 0.5 },
});
const srgb = (hex) => `srgb:${[1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(5)).join(",")},1.00000`;
write("build/icon.icon/icon.json", `${JSON.stringify({
  fill: { solid: srgb(PLUM) },
  groups: [group("Tako", [{ value: "tako.svg" }], "neutral")],
  "supported-platforms": { squares: ["macOS"] },
}, null, 2)}\n`);

// png-in-ico: a 6 byte header, a 16 byte entry per image, then the pngs; 256 is written as 0
function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i;
    head[at] = size >= 256 ? 0 : size;
    head[at + 1] = size >= 256 ? 0 : size;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(data.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...images.map((image) => image.data)]);
}
write("build/icon.ico", ico([16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, data: png(MAC, size) }))));

// a macOS template image: only its alpha is read, the system paints it to match the menu bar
const TRAY = svg(16, 16, `<path fill="#000" d="${markPath({ cx: 8, cy: 8, width: 15 })}"/>`);
write("electron/resources/trayTemplate.png", png(TRAY, 16));
write("electron/resources/trayTemplate@2x.png", png(TRAY, 32));
for (const [name, fill] of [["white", "#fff"], ["black", "#000"]]) {
  write(`electron/resources/tray-${name}.png`, png(svg(16, 16, `<path fill="${fill}" d="${markPath({ cx: 8, cy: 8, width: 15 })}"/>`), 32));
}

write("public/app-icon.svg", `${FAVICON}\n`);
write("apps/dashboard/favicon.svg", `${FAVICON}\n`);
write("public/app-icon-192.png", png(FULL, 192));
write("public/app-icon-512.png", png(FULL, 512));
write("public/apple-touch-icon.png", png(FULL, 180));
