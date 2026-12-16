import type { DeviceLink } from "../device-link/link.ts";
import type { SharedDoc } from "../home/docs.ts";
import type { RouteHandler } from "../routes/table.ts";
import type { Store } from "../store.ts";
import { createDeviceBotRoutes } from "./routes.ts";
import { serveOwnApp } from "./serve.ts";

export function startDeviceBots(deps: { link: DeviceLink; routes: RouteHandler[]; dataDir: string; port: number; ownerToken: () => string | undefined;
  broadcast: (payload: Record<string, unknown>) => void; here: (botId: string) => boolean; store: Pick<Store, "bots" | "reorderBots"> }): SharedDoc {
  serveOwnApp(deps.link, { port: deps.port, ownerToken: deps.ownerToken });
  const { routes, botOrder } = createDeviceBotRoutes({ link: deps.link, dataDir: deps.dataDir, broadcast: deps.broadcast, here: deps.here, store: deps.store });
  deps.routes.unshift(routes);
  return botOrder;
}
