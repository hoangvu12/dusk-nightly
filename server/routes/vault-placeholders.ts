import type { createVaultPlaceholders } from "../host/vault-placeholders.ts";
import type { PlaceholderOwner } from "../secret-placeholders.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

export const USE_SECRET_PATH = "/api/internal/use-secret";
export const SECRET_RUN_PATH = "/api/internal/secret-run";

export function createVaultPlaceholderRoutes(deps: {
  placeholders: Pick<ReturnType<typeof createVaultPlaceholders>, "use" | "run">;
  owner: PlaceholderOwner;
  readBody(): ReturnType<RouteContext["readBody"]>;
}): RouteHandler {
  return async ({ res, path, method, json }) => {
    if (method !== "POST" || (path !== USE_SECRET_PATH && path !== SECRET_RUN_PATH)) return PASS;
    const answer = await (path === USE_SECRET_PATH ? deps.placeholders.use : deps.placeholders.run)(deps.owner, await deps.readBody());
    return json(res, answer.status, answer.body);
  };
}
