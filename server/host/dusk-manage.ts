import type { ServerResponse } from "node:http";
import { z } from "zod";

import { PASS } from "../routes/table.ts";
import { DUSK_MANAGE_PATH } from "../drivers/agents-manage-tool.ts";

/** Security: app settings with no key, sign-in, safety, audit, computer or billing in them. */
const MANAGED_APP_FIELDS = [
  "defaultModelSelection", "newBots", "automaticRecovery", "cacheKeepWarm", "language", "computerName", "talkingStyle", "spokenProgress", "rooms", "context", "memory", "features",
] as const;

const shown = (value: unknown): string => value === undefined ? "default" : JSON.stringify(value).slice(0, 200);

export function createDuskManage(deps: { config(): Record<string, unknown> }) {
  return {
    async internal(ctx: { method: string; path: string; res: ServerResponse; json: (res: ServerResponse, status: number, body: unknown) => void; readBody: () => Promise<unknown> }): Promise<typeof PASS | void> {
      if (ctx.path !== DUSK_MANAGE_PATH) return PASS;
      if (ctx.method !== "POST") return ctx.json(ctx.res, 405, { error: "method not allowed" });
      if (!z.strictObject({}).safeParse(await ctx.readBody()).success) return ctx.json(ctx.res, 400, { error: "manage_dusk takes nothing; read a bot's settings with get_bot." });
      const config = deps.config();
      return ctx.json(ctx.res, 200, { text: MANAGED_APP_FIELDS.map((field) => `${field}: ${shown(config[field])}`).join("\n") });
    },
  };
}
