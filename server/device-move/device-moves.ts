import type { BotMovedTo } from "../../shared/wire.ts";
import type { DeviceLink } from "../device-link/link.ts";
import type { RouteHandler } from "../routes/table.ts";
import type { BotRecord, Store } from "../store.ts";
import { startReceiving, type ReceiveDeps } from "./receive.ts";
import { revokeLeftOverSessions } from "./self-api.ts";
import { createDeviceMoveSender, type SendDeps } from "./send.ts";

export function createDeviceMoves(deps: Omit<SendDeps, "link"> & Omit<ReceiveDeps, "link"> & { link: DeviceLink }): RouteHandler {
  revokeLeftOverSessions(deps.sessions);
  startReceiving(deps);
  return createDeviceMoveSender(deps);
}

export function botRunsHere(store: Pick<Store, "bot">, deviceId: string): (botId: string) => boolean {
  return (botId) => {
    const bot = store.bot(botId) as (BotRecord & { movedTo?: BotMovedTo }) | null | undefined;
    if (!bot) return false;
    return bot.movedTo?.state !== "moved" && bot.movedTo?.team.id !== deviceId;
  };
}
