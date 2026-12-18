import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

process.env.DUSK_STAGE_TEAM ??= "./cards-team.ts";
process.env.DUSK_STAGE_PLATFORM ??= "android";
const { overflow, startStage } = await import("./stage.ts");
const { CARD_BOTS } = await import("./cards-team.ts");

const out = process.argv[2] ?? join(tmpdir(), "dusk-phone-cards");
const SCREENS = [{ width: 390, height: 844 }, { width: 360, height: 780 }];
const THUMB = 44;
const NAV_ROOM = 110;
const DROP_IPHONE_GLASS = `new MutationObserver(() => { const root = document.documentElement; if (root && "mobileGlass" in root.dataset) delete root.dataset.mobileGlass; }).observe(document, { attributes: true, subtree: true, attributeFilter: ["data-mobile-glass"] });`;

const failures: string[] = [];
function check(where: string, what: string, ok: boolean, seen: unknown) {
  console.log(`${ok ? "ok  " : "FAIL"} ${where}: ${what}${ok ? "" : ` (saw ${JSON.stringify(seen)})`}`);
  if (!ok) failures.push(`${where}: ${what}`);
}

const CARD_FIT = `[...document.querySelectorAll("[data-mobile-chat] [data-ui-card]")].map((card) => {
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== "hidden" && !el.closest(".sr-only"); };
  const name = (el) => (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 30);
  const box = card.getBoundingClientRect();
  const controls = [...card.querySelectorAll("button, select, input:not(.sr-only), textarea, [role=tab], input.sr-only + label, input.sr-only ~ label")].filter(visible);
  const reach = (el) => {
    const r = el.getBoundingClientRect(), after = getComputedStyle(el, "::after");
    const pad = after.content !== "none" && after.position === "absolute" ? [parseFloat(after.width) || 0, parseFloat(after.height) || 0] : [0, 0];
    return { name: name(el), w: Math.round(Math.max(r.width, pad[0])), h: Math.round(Math.max(r.height, pad[1])) };
  };
  const small = controls.map(reach).filter((c) => Math.min(c.w, c.h) < ${THUMB});
  const typed = [...card.querySelectorAll("input:not([type=checkbox], [type=radio], [type=range]), textarea, select")]
    .map((el) => ({ name: name(el), size: parseFloat(getComputedStyle(el).fontSize) })).filter((f) => f.size < 16);
  return { id: card.dataset.uiCard, left: box.left, right: box.right, height: box.height, small, typed };
})`;

const TAPBACK_AND_CLIP_EDGE = `(() => {
  const pill = document.querySelector("[data-mobile-chat] [data-media-reactions] .chat-reaction-pill");
  if (!pill) return null;
  let clip = pill.parentElement;
  while (clip && getComputedStyle(clip).overflowX === "visible") clip = clip.parentElement;
  return { right: pill.getBoundingClientRect().right, edge: Math.min(innerWidth, clip ? clip.getBoundingClientRect().right : innerWidth) };
})()`;

const scrollTo = (index: number, edge: "top" | "bottom") => `(async () => {
  const card = document.querySelectorAll("[data-mobile-chat] [data-ui-card]")[${index}];
  let scroller = card.parentElement;
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  const r = card.getBoundingClientRect();
  scroller.scrollTop += ${edge === "top" ? `r.top - ${NAV_ROOM}` : `r.bottom - (innerHeight - ${NAV_ROOM * 1.6})`};
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
})()`;

mkdirSync(out, { recursive: true });
const started = Date.now();
const stage = await startStage();
await stage.page.send("Page.addScriptToEvaluateOnNewDocument", { source: DROP_IPHONE_GLASS });
try {
  for (const screen of SCREENS) {
    await stage.page.send("Emulation.setDeviceMetricsOverride", { ...screen, deviceScaleFactor: 3, mobile: true });
    for (const scheme of ["light", "dark"] as const) {
      for (const { name } of CARD_BOTS) {
        const where = `${name} ${screen.width} ${scheme}`;
        try {
          await stage.home(scheme);
          await stage.chat(name);
          await stage.page.evaluate(`document.activeElement?.blur?.()`);
          if (name === "Nova") {
            const pill = await stage.page.evaluate(TAPBACK_AND_CLIP_EDGE);
            check(where, "a file's tapback sits inside the chat column", pill && pill.right <= pill.edge + 0.5, pill);
            writeFileSync(join(out, `nova-tapback-${screen.width}-${scheme}.png`), await stage.page.capture());
          }
          const cards = await stage.page.evaluate(CARD_FIT) as Array<{ id: string; left: number; right: number; height: number; small: unknown[]; typed: unknown[] }>;
          check(where, "shows its cards", cards.length > 0, cards.length);
          if (!cards.length) writeFileSync(join(out, `${name.toLowerCase()}-no-cards-${screen.width}-${scheme}.png`), await stage.page.capture());
          for (const [index, card] of cards.entries()) {
            const label = `${where} card ${index + 1}`;
            check(label, "fits the screen's width", card.left >= 0 && card.right <= screen.width + 0.5, [card.left, card.right]);
            check(label, `every control answers a ${THUMB}px touch`, card.small.length === 0, card.small);
            check(label, "no typing field is under 16px", card.typed.length === 0, card.typed);
            const edges = card.height > screen.height - NAV_ROOM * 2.6 ? ["top", "bottom"] as const : ["top"] as const;
            for (const edge of edges) {
              await stage.page.evaluate(scrollTo(index, edge));
              await delay(400);
              const file = join(out, `${name.toLowerCase()}-card${index + 1}${edges.length > 1 ? `-${edge}` : ""}-${screen.width}-${scheme}.png`);
              writeFileSync(file, await stage.page.capture());
              console.log(file);
            }
          }
          check(where, "nothing runs off the side", (await stage.page.evaluate(overflow)).length === 0, await stage.page.evaluate(overflow));
        } catch (error) {
          check(where, "draws", false, (error as Error).message.split("\n")[0]);
        }
      }
    }
  }
} finally {
  await stage.stop();
}
console.log(`\n${failures.length ? `${failures.length} failed` : "all held"} in ${Math.round((Date.now() - started) / 1000)}s`);
process.exit(failures.length ? 1 : 0);
