import type { ServerResponse } from "node:http";
import { z } from "zod";

import { peerAllowed } from "../peer-roster.ts";
import type { RouteAnswer } from "../answer-as.ts";
import type { BotRecord } from "../store.ts";
import { PASS } from "../routes/table.ts";
import { DUSK_MANAGE_PATH } from "../drivers/agents-manage-tool.ts";
import type { ListedRow } from "../home-index/rows.ts";
import { ON_DEVICE_PARAM } from "../../shared/device-link.ts";

const MANAGED_BOT_FIELDS = [
  "name", "title", "description", "soul", "color", "replyStyle", "voice", "speakReplies", "voiceNotes", "notifications",
  "modelSelection", "fallback", "helperModel", "limitMode", "compactAt", "freshSession", "cacheKeepWarm",
  "memoryEnabled", "memoryUpkeep", "suggestions", "browser", "xResearch", "recordBrowserSteps", "cwd", "section", "pinned", "hidden",
] as const;

/** Security: app settings with no key, sign-in, safety, audit, computer or billing in them. */
const MANAGED_APP_FIELDS = [
  "defaultModelSelection", "newBots", "automaticRecovery", "cacheKeepWarm", "language", "computerName", "talkingStyle", "spokenProgress", "rooms", "context", "memory", "features",
] as const;

const bodySchema = z.strictObject({ bot: z.string().max(128).optional() });

export interface Engine { instanceId: string; displayName: string; snapshot: { state: string }; models: unknown; capabilities?: { effortLevels?: readonly string[] } }

type Target = BotRecord | ListedRow & { name: string };

export interface DuskManageDeps {
  bot(id: string): BotRecord | undefined;
  bots(): readonly BotRecord[];
  botsElsewhere(): readonly ListedRow[];
  readAsOwner(path: string): Promise<RouteAnswer>;
  config(): Record<string, unknown>;
  engines(): Promise<readonly Engine[]>;
}

const errorOf = (answer: RouteAnswer): string => {
  const error = (answer.body as { error?: unknown } | null)?.error;
  return typeof error === "string" && error.trim() ? error.slice(0, 300) : "That could not be read.";
};
const shown = (value: unknown): string => value === undefined ? "default" : JSON.stringify(value).slice(0, 200);

function engineLines(engines: readonly Engine[]): string {
  return engines.map((engine) => {
    const options = (engine.models as { options?: Array<{ id?: unknown }> } | null)?.options ?? [];
    const ids = options.map((option) => option.id).filter((id): id is string => typeof id === "string").slice(0, 24);
    const effort = engine.capabilities?.effortLevels?.length ? `; effort ${engine.capabilities.effortLevels.join("/")}` : "";
    return `- ${engine.displayName} (instanceId ${engine.instanceId}, ${engine.snapshot.state}): ${ids.join(", ") || "its default model"}${effort}`;
  }).join("\n");
}

export function createDuskManage(deps: DuskManageDeps) {
  const named = (from: BotRecord, raw: string | undefined): Target | string => {
    const wanted = raw?.trim();
    if (!wanted || wanted === from.id) return from;
    const sameAudience = (bot: Target) => bot.id === from.id || peerAllowed({ visibility: from.visibility }, bot);
    const listed: Target[] = [...deps.bots(), ...deps.botsElsewhere().map((row) => ({ ...row, name: String(row.name ?? "") }))];
    const byId = listed.find((bot) => bot.id === wanted);
    if (byId) return sameAudience(byId) ? byId : `@${byId.name} is seen by different people than you, so read it in its own settings.`;
    const matches = listed.filter((bot) => sameAudience(bot) && bot.name.trim().toLowerCase() === wanted.toLowerCase());
    if (matches.length === 1) return matches[0]!;
    return matches.length ? `${matches.length} bots are named "${wanted}": pass the id from list_bots.` : `No bot "${wanted}": pass an id from list_bots.`;
  };

  async function settingsOf(target: Target): Promise<{ record: Record<string, unknown> } | { refused: RouteAnswer }> {
    const here = deps.bot(target.id);
    if (here) return { record: here as unknown as Record<string, unknown> };
    const answer = await deps.readAsOwner(`/api/bots?messages=0&${ON_DEVICE_PARAM}=${encodeURIComponent(String((target as ListedRow).owner))}`);
    const found = ((answer.body as { bots?: Array<Record<string, unknown>> } | null)?.bots ?? []).find((bot) => bot.id === target.id);
    if (found) return { record: found };
    return { refused: answer.status === 200 ? { status: 404, body: { error: `@${target.name} is no longer on its device.` } } : answer };
  }

  async function describe(target: Target, record: Record<string, unknown>): Promise<string> {
    const settings = MANAGED_BOT_FIELDS.map((field) => `${field}: ${shown(record[field])}`).join("\n");
    return `@${target.name} (id ${target.id}):\n${settings}\n\nEngines and models for modelSelection {instanceId, model, effort}:\n${engineLines(await deps.engines())}`;
  }

  function appListing(): string {
    const config = deps.config();
    return MANAGED_APP_FIELDS.map((field) => `${field}: ${shown(config[field])}`).join("\n");
  }

  return {
    async internal(ctx: { method: string; path: string; res: ServerResponse; json: (res: ServerResponse, status: number, body: unknown) => void; botId: string; readBody: () => Promise<unknown> }): Promise<typeof PASS | void> {
      if (ctx.path !== DUSK_MANAGE_PATH) return PASS;
      if (ctx.method !== "POST") return ctx.json(ctx.res, 405, { error: "method not allowed" });
      const parsed = bodySchema.safeParse(await ctx.readBody());
      if (!parsed.success) return ctx.json(ctx.res, 400, { error: "manage_dusk takes bot, or nothing for yourself and the app." });
      const from = deps.bot(ctx.botId);
      if (!from) return ctx.json(ctx.res, 403, { error: "unknown sender" });
      if (parsed.data.bot === undefined) return ctx.json(ctx.res, 200, { text: `${appListing()}\n\n${await describe(from, from as unknown as Record<string, unknown>)}` });
      const target = named(from, parsed.data.bot);
      if (typeof target === "string") return ctx.json(ctx.res, 404, { error: target });
      const read = await settingsOf(target);
      return "refused" in read ? ctx.json(ctx.res, read.refused.status, { error: errorOf(read.refused) }) : ctx.json(ctx.res, 200, { text: await describe(target, read.record) });
    },
  };
}
