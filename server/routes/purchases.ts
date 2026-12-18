// POST /api/internal/purchase/confirm: the "Confirm purchase" card a bot posts before a purchase's final step, answered
// by the person's tap. A confirmation lets the bot's browser take that one step (server/purchase-gate.ts).
import type { ServerResponse } from "node:http";

import { parsePurchaseSummary } from "../../shared/purchase.ts";
import type { OutboundHold, OutboundHoldBot } from "../outbound-hold.ts";
import { computerPurchasePasses } from "../computer-purchase.ts";
import { purchaseGate } from "../purchase-gate.ts";
import type { json as sendJson } from "../harness/http.ts";
import { PASS } from "./table.ts";

export const CONFIRM_PURCHASE_PATH = "/api/internal/purchase/confirm";

export interface PurchaseRouteDeps {
  hold: Pick<OutboundHold, "confirmPurchase">;
  bot(id: string): OutboundHoldBot | undefined;
}

export interface PurchaseRouteContext {
  method: string;
  path: string;
  res: ServerResponse;
  json: typeof sendJson;
  botId: string;
  threadId: string;
  readBody: () => Promise<unknown>;
  /** The browser session this turn drives, which a confirmation lets finish the purchase. */
  browserSession?: string;
  active?: () => boolean;
}

export function createPurchaseRoutes(deps: PurchaseRouteDeps) {
  return async (ctx: PurchaseRouteContext): Promise<typeof PASS | void> => {
    if (ctx.method !== "POST" || ctx.path !== CONFIRM_PURCHASE_PATH) return PASS;
    const body = await ctx.readBody().catch(() => null) as Record<string, unknown> | null;
    const bot = deps.bot(ctx.botId);
    if (!bot) return void ctx.json(ctx.res, 404, { error: "no such bot" });
    if (!body || typeof body !== "object") return void ctx.json(ctx.res, 400, { error: "Send {summary}." });
    const parsed = parsePurchaseSummary(body.summary);
    if (!parsed.ok) return void ctx.json(ctx.res, 400, { error: parsed.error });
    const answer = await deps.hold.confirmPurchase({ bot, threadId: ctx.threadId, summary: parsed.value, active: ctx.active ?? (() => true) });
    if (!answer.ok) return void ctx.json(ctx.res, 409, { error: answer.text });
    if (ctx.browserSession) purchaseGate.grant(ctx.browserSession);
    computerPurchasePasses.grant(ctx.threadId);
    return void ctx.json(ctx.res, 200, {
      text: "The person confirmed this purchase. Take the final step now, once, then tell them it is done with the order number if the page shows one.",
    });
  };
}
