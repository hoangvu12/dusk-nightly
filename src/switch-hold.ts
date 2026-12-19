// Runs before the app's own code: a page a switch of place opened paints the mascot the page before handed on, where
// the boot cover draws it, so no frame between the two pages is empty. Kept tiny so it is first to run.
import { takoStillSvg } from "../electron/tako-still.mjs";
import { HANDED_KEY, HOLD_ID } from "./lib/switch-hold-key";

const PAGES_WITHOUT_THE_APP = new Set(["/home", "/reconnect", "/pair", "/desktop-viewer"]);

function hold() {
  if (PAGES_WITHOUT_THE_APP.has(location.pathname)) return;
  const look = window.duskDesktop?.workspaces?.takeLook?.();
  if (!look) return;
  (window as unknown as Record<string, unknown>)[HANDED_KEY] = look;
  if (!look.ink || !look.ground) return;
  const cover = document.createElement("div");
  cover.id = HOLD_ID;
  cover.setAttribute("aria-hidden", "true");
  cover.style.cssText = `position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:${look.ground}`;
  cover.innerHTML = takoStillSvg({ ink: look.ink, size: 64 });
  document.body.append(cover);
}

try { hold(); } catch { /* the boot cover still shows once the app loads */ }
