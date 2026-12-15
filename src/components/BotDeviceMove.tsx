import { useEffect, useState } from "react";

import { api } from "@/state/store";
import type { DevicesView, WireDevice } from "../../shared/device-link";

export function useOtherOnlineDevices(open: boolean): WireDevice[] {
  const [devices, setDevices] = useState<WireDevice[]>([]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void api<DevicesView>("/api/devices", { background: true }).then(
      (view) => { if (live) setDevices(view.devices.filter((device) => !device.self && device.online)); },
      () => { if (live) setDevices([]); },
    );
    return () => { live = false; };
  }, [open]);
  return devices;
}

export function moveBotToDevice(botId: string, deviceId: string): Promise<unknown> {
  return api(`/api/device-moves/${botId}`, { method: "POST", body: JSON.stringify({ deviceId }) });
}
