import type { api } from "@/state/store";
import { ON_DEVICE_PARAM } from "../../shared/device-link";

export function onDevice(request: typeof api, deviceId: string): typeof api {
  return (path, init) => request(`${path}${path.includes("?") ? "&" : "?"}${ON_DEVICE_PARAM}=${encodeURIComponent(deviceId)}`, init);
}
