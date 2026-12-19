import { EMAIL_INTERNAL_MCP_PATH } from "./email/host.ts";
import { PHONE_INTERNAL_MCP_PATH } from "./phones/rpc.ts";
import { SECRET_RUN_PATH, USE_SECRET_PATH } from "./routes/vault-placeholders.ts";

/** Security invariant: a room turn never reaches the owner's personal accounts, vault, signed-in browser, mail or phone. */
const WALLED_PATHS = new Set([
  USE_SECRET_PATH,
  SECRET_RUN_PATH,
  "/api/internal/request-credential",
  "/api/internal/request-sign-in",
  "/api/internal/fill-login",
  "/api/internal/request-screen-access",
  "/api/internal/phone/claim",
  EMAIL_INTERNAL_MCP_PATH,
  PHONE_INTERNAL_MCP_PATH,
]);

export const ROOM_WALL_REFUSAL = "This is a group room: it can't use anyone's personal accounts, vault, mail, phone or signed-in browser. "
  + "Work with what the room shares, and tell the person to ask you in their own chat for anything personal.";

export function roomWallRefused(path: string): boolean {
  return WALLED_PATHS.has(path) || path.startsWith("/api/internal/connectors/");
}

/** A room conversation, not a two-bot channel: the turn runs as the room's Team Bot. */
export function walledRoom(group: { dm?: boolean } | undefined): boolean {
  return Boolean(group && !group.dm);
}
