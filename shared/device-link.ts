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
