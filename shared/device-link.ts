/** One Device (a machine running a dusk server on the owner's tailnet), as `GET /api/devices` lists it. */
export interface WireDevice {
  /** The Device's environment id, stable across restarts and Tailscale address changes. */
  id: string;
  /** Editable; defaults to the Tailscale host name. */
  name: string;
  /** False for a Device seen before that does not answer the device link now. */
  online: boolean;
  /** When this Device last answered the device link, as ISO 8601 UTC to the second; absent for one never heard since this was
   * recorded. */
  lastSeenAt?: string;
  /** Set while Tailscale reports the Device on but its dusk does not answer the device link on this port: unreachable,
   * not offline. */
  unreachablePort?: number;
  /** Node's `process.platform` there; absent for a Device on a dusk that doesn't say. */
  platform?: string;
  /** The Device never sleeps; defaults to on for a server with no desktop app. */
  alwaysOn: boolean;
  /** The Device that answered this list. */
  self: boolean;
}

/** `GET /api/devices`. `tailnet` is false while this Device has no running Tailscale, so it finds no others. */
export interface DevicesView {
  tailnet: boolean;
  devices: WireDevice[];
}

/** `PATCH /api/devices/:id`: either or both. */
export interface DeviceSettings {
  name?: string;
  alwaysOn?: boolean;
}

export const ON_DEVICE_PARAM = "onDevice";
export const UPLOAD_THREAD_PARAM = "threadId";

export const isoSecond = (at: number) => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");

export function ago(at: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1_000));
  if (seconds < 60) return "just now";
  if (seconds < 3_600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)} h ago`;
  return seconds < 172_800 ? "1 day ago" : `${Math.floor(seconds / 86_400)} days ago`;
}

export function lastSeen(lastSeenAt: string, now = Date.now(), what = "last seen"): string {
  return `${what} ${lastSeenAt}, ${ago(Date.parse(lastSeenAt), now)}`;
}
