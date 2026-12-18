import type { DeviceLink } from "../device-link/link.ts";
import { indexHome } from "../home-index/device.ts";
import type { Store } from "../store.ts";
import type { MovedOut } from "../device-move/moved-out.ts";
import { createDeviceBotRoutes, type HostedHere } from "./routes.ts";
import { serveOwnApp } from "./serve.ts";

export function startDeviceBots(deps: { link: DeviceLink; port: number; ownerToken: () => string | undefined;
  broadcast: (payload: Record<string, unknown>, options?: { adminOnly?: boolean }) => void; here: (botId: string) => boolean; store: Pick<Store, "bots" | "reorderBots" | "onChange">; chosenHome(): string | null;
  hostedHere: HostedHere; localBot(id: string): object | null; movedOut(botId: string): MovedOut | null }): ReturnType<typeof createDeviceBotRoutes> {
  const own = { port: deps.port, ownerToken: deps.ownerToken };
  serveOwnApp(deps.link, own);
  return createDeviceBotRoutes({ link: deps.link, broadcast: deps.broadcast, here: deps.here, store: deps.store, own,
    home: () => indexHome(deps.link, deps.chosenHome()), chosenHome: deps.chosenHome, hostedHere: deps.hostedHere, localBot: deps.localBot, movedOut: deps.movedOut });
}
