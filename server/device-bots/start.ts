import type { DeviceLink } from "../device-link/link.ts";
import { indexHome } from "../home-index/device.ts";
import type { RouteHandler } from "../routes/table.ts";
import type { Store } from "../store.ts";
import { createDeviceBotRoutes } from "./routes.ts";
import { serveOwnApp } from "./serve.ts";

export function startDeviceBots(deps: { link: DeviceLink; routes: RouteHandler[]; port: number; ownerToken: () => string | undefined;
  broadcast: (payload: Record<string, unknown>) => void; here: (botId: string) => boolean; store: Pick<Store, "bots" | "reorderBots" | "onChange">; chosenHome(): string | null }): Omit<ReturnType<typeof createDeviceBotRoutes>, "routes"> {
  const own = { port: deps.port, ownerToken: deps.ownerToken };
  serveOwnApp(deps.link, own);
  const { routes, ...rest } = createDeviceBotRoutes({ link: deps.link, broadcast: deps.broadcast, here: deps.here, store: deps.store, own, home: () => indexHome(deps.link, deps.chosenHome()) });
  deps.routes.unshift(routes);
  return rest;
}
