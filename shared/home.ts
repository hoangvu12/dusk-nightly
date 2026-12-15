import type { WireDevice } from "./device-link.ts";

/** `GET /api/home`: the Device that holds the shared settings, and the device list as it keeps it. */
export interface HomeView {
  /** Null until the owner picks one. */
  home: string | null;
  /** False while this Device cannot reach Home: it works from its own copy of the shared settings. */
  reachable: boolean;
  devices: WireDevice[];
}
