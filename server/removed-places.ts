import { buildOffersPlace } from "../shared/removed-places.ts";
import { serverLine } from "./server-lines.ts";
import type { Store } from "./store.ts";

export const LOCAL_VM_REMOVED = "Private desktop isn't part of this version of dusk bot. Set Works on to Auto, This computer or Cloud desktop.";

const REMOVED_PLACE_LINE = { vm: "server.removedPlaces.vm", browser: "server.removedPlaces.browser" } as const;

export function moveOffRemovedPlaces(store: Store, builtInBrowserEnabled: boolean, language: string | undefined): void {
  for (const bot of store.bots) {
    for (const task of store.tasks(bot.id)) {
      if (task.surface && !buildOffersPlace(task.surface, builtInBrowserEnabled)) store.patchTask(bot.id, task.threadId, { surface: undefined, surfaceSource: undefined });
    }
    const place = bot.computer;
    if ((place !== "vm" && place !== "browser") || buildOffersPlace(place, builtInBrowserEnabled)) continue;
    store.patchBot(bot.id, { computer: undefined });
    store.appendMessage(bot.threadId, { role: "bot", kind: "activity", tool: { name: serverLine(language, REMOVED_PLACE_LINE[place]), ok: true } });
  }
}
