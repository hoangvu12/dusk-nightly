import { runsOn } from "../bot-moves.ts";
import type { DeviceLink } from "../device-link/link.ts";
import type { Store } from "../store.ts";
import { startReceiving, type ReceiveDeps } from "./receive.ts";
import { leaveForGood } from "./moved-out.ts";
import { revokeLeftOverSessions } from "./self-api.ts";
import { createDeviceMoveSender, type SendDeps } from "./send.ts";

export function createDeviceMoves(deps: Omit<SendDeps, "link"> & Omit<ReceiveDeps, "link"> & { link: DeviceLink; store: Pick<Store, "bots"> }) {
  revokeLeftOverSessions(deps.sessions);
  const devices = new Set(deps.link.devices().filter((device) => !device.self).map((device) => device.id));
  for (const bot of deps.store.bots) if (bot.movedTo?.state === "moved" && devices.has(bot.movedTo.team.id)) leaveForGood(deps, bot, bot.movedTo.team.id, bot.movedTo.at);
  startReceiving(deps);
  return createDeviceMoveSender(deps);
}

export function botRunsHere(store: Pick<Store, "ownBot">, deviceId: string): (botId: string) => boolean {
  return (botId) => {
    const bot = store.ownBot(botId);
    return Boolean(bot && runsOn(bot, deviceId));
  };
}
