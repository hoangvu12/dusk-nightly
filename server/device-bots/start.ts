import type { DeviceLink } from "../device-link/link.ts";
import type { RouteHandler } from "../routes/table.ts";
import { createDeviceBotRoutes } from "./routes.ts";
import { serveOwnApp } from "./serve.ts";

export function startDeviceBots(deps: { link: DeviceLink; routes: RouteHandler[]; dataDir: string; port: number; ownerToken: () => string | undefined;
  broadcast: (payload: Record<string, unknown>) => void }): void {
  serveOwnApp(deps.link, { port: deps.port, ownerToken: deps.ownerToken });
  deps.routes.unshift(createDeviceBotRoutes({ link: deps.link, dataDir: deps.dataDir, broadcast: deps.broadcast }));
}
