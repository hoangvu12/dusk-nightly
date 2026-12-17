import type { DeviceLink } from "../device-link/link.ts";
import type { Store } from "../store.ts";
import { startReceiving, type ReceiveDeps } from "./receive.ts";
import { revokeLeftOverSessions } from "./self-api.ts";
import { createDeviceMoveSender, type SendDeps } from "./send.ts";

export function createDeviceMoves(deps: Omit<SendDeps, "link"> & Omit<ReceiveDeps, "link"> & { link: DeviceLink }) {
  revokeLeftOverSessions(deps.sessions);
  startReceiving(deps);
  return createDeviceMoveSender(deps);
}

export function botRunsHere(store: Pick<Store, "ownBot">, deviceId: string): (botId: string) => boolean {
  return (botId) => {
    const bot = store.ownBot(botId);
    if (!bot) return false;
    return bot.movedTo?.state !== "moved" && bot.movedTo?.team.id !== deviceId;
  };
}
