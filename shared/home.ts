import type { WireDevice } from "./device-link.ts";

/** Why `GET /api/bots` lists only this Device's bots: no Home is chosen, or Home does not answer. Null when it lists every Device's. */
export type SharedListGap = "no-home" | "home-unreachable" | null;

/** `GET /api/home`: the Device that holds the shared settings, and this Device's list of Devices. */
export interface HomeView {
  /** Null until the owner picks one. */
  home: string | null;
  /** False while this Device cannot reach Home: it works from its own copy of the shared settings. */
  reachable: boolean;
  devices: WireDevice[];
}
