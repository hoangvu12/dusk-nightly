import { z } from "zod";

import { linkRoute } from "../device-link/route.ts";
import { isValidSshAlias } from "../vps-config.ts";

const botId = z.string().regex(/^[\w-]{8,128}$/u);
const answer = z.object({ status: z.number().int(), body: z.unknown() });

export const moveBegin = linkRoute("bot-move-begin", z.object({ bot: botId }), z.object({}));

export const movePart = linkRoute("bot-move-part", z.object({ bot: botId, upload: z.string().regex(/^[\w-]{1,64}$/u), offset: z.number().int().min(0), data: z.string() }),
  z.object({ received: z.number().int() }));

export const moveRequest = linkRoute("bot-move-request", z.object({
  bot: botId,
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  route: z.string().startsWith("/").max(16_000),
  json: z.unknown().optional(),
  bytes: z.string().optional(),
  upload: z.string().regex(/^[\w-]{1,64}$/u).optional(),
  type: z.string().max(200).optional(),
}), answer);

const carriedComputer = z.object({
  computer: z.enum(["cloud", "vm", "local", "browser", "off"]).optional(),
  vpsAlias: z.string().refine(isValidSshAlias).optional(),
  auto: z.object({ computerId: z.string().min(1).max(128), kind: z.enum(["ssh", "e2b"]) }).optional(),
});

export const moveDone = linkRoute("bot-move-done", z.object({ bot: botId, on: z.array(z.string().max(200)).max(500), computer: carriedComputer.optional() }),
  z.object({ switched: z.number().int() }));

export const moveAbandon = linkRoute("bot-move-abandon", z.object({ bot: botId }), z.object({}));
