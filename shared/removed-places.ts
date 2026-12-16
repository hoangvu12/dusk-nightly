import type { Surface } from "./wire.ts";

export function buildOffersPlace(place: Surface, builtInBrowserEnabled: boolean): boolean {
  return place !== "vm" && (place !== "browser" || builtInBrowserEnabled);
}
