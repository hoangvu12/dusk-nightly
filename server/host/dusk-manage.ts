// What a bot may change in dusk for its owner: its own and the owner's other bots' setup, and the app's settings. Each
// change goes through the route the app's own Settings save with (the same validation and side effects), as the
// machine's owner, and only on a turn owner-control.ts lets through.
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { z } from "zod";

import { APP_SETTINGS_TITLE, DUSK_SETTINGS_CARD } from "../../shared/ask-first.ts";
import type { AskFirstOutcome, AskFirstRequest } from "../ask-first.ts";
import { peerAllowed } from "../peer-roster.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { BotRecord } from "../store.ts";
import { dispatchRoutes, PASS, ROUTES } from "../routes/table.ts";
import { DUSK_MANAGE_PATH } from "../drivers/agents-manage-tool.ts";
import type { ListedRow } from "../home-index/rows.ts";
import { ON_DEVICE_PARAM } from "../../shared/device-link.ts";

/** Security: what the owner sees in a bot's settings, minus every permission, sharing, reach, send, computer and
 * credential field. A bot never widens what another bot (or itself) may do or reach this way. */
export const MANAGED_BOT_FIELDS = [
  "name", "title", "description", "soul", "color", "replyStyle", "voice", "speakReplies", "voiceNotes", "notifications",
  "modelSelection", "keepThreadModels", "fallback", "helperModel", "limitMode", "compactAt", "freshSession", "cacheKeepWarm",
  "memoryEnabled", "memoryUpkeep", "suggestions", "browser", "xResearch", "recordBrowserSteps", "cwd", "section", "pinned", "hidden",
] as const;

/** Security: app settings with no key, sign-in, safety, audit, computer or billing in them. */
export const MANAGED_APP_FIELDS = [
  "defaultModelSelection", "newBots", "automaticRecovery", "cacheKeepWarm", "language", "computerName", "talkingStyle", "spokenProgress", "rooms", "context", "memory", "features",
] as const;
const FEATURE_FIELDS: ReadonlySet<string> = new Set([
  "skillAuthoring", "showToolCalls", "browser", "llmThreadTitles", "quickUpdates", "smartSetupChoices", "autoRecall", "skillsLibrary",
  "roomMemoryCapture", "parallelRoomJobs", "suggestions", "suggestionsPerDay", "routineWakeAgain",
]);

const widensBotReach = (key: string, value: unknown) => key === "cwd" || ((key === "xResearch" || key === "browser") && value !== false);
const widensAppReach = (key: string, value: unknown) => key === "browser" && value !== false;

const changes = z.record(z.string(), z.unknown());
const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("get"), bot: z.string().max(128).optional() }).strict(),
  z.object({ action: z.literal("set_bot"), bot: z.string().max(128).optional(), changes }).strict(),
  z.object({ action: z.literal("set_app"), changes }).strict(),
]);

export interface RouteAnswer { status: number; body: unknown }
export interface Engine { instanceId: string; displayName: string; snapshot: { state: string }; models: unknown; capabilities?: { effortLevels?: readonly string[] } }

type Method = "GET" | "PATCH";
type Target = BotRecord | ListedRow & { name: string };

export interface DuskManageDeps {
  bot(id: string): BotRecord | undefined;
  bots(): readonly BotRecord[];
  botsElsewhere(): readonly ListedRow[];
  /** owner-control.ts's answer for this turn; `writesInstructions` for a change to a SOUL. */
  refusal(botId: string, threadId: string, writesInstructions?: boolean): string | null;
  /** A workspace move or restore holds every change. */
  frozen(): boolean;
  route(path: string, method: Method, body?: Record<string, unknown>): Promise<RouteAnswer>;
  config(): Record<string, unknown>;
  engines(): Promise<readonly Engine[]>;
  decided(row: { threadId: string; botId: string; botName: string; tool: string; summary: string; asked?: Exclude<AskFirstOutcome, "deny"> }): void;
}

const OWNER: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };

export async function answerAsOwner(path: string, method: Method, body?: Record<string, unknown>): Promise<RouteAnswer> {
  let answered: RouteAnswer | null = null;
  let status = 500;
  const res = { headersSent: false, writableEnded: false, setHeader() {}, getHeader() { return undefined; },
    writeHead(code: number) { status = code; return res; },
    end(bytes?: Buffer) { answered = { status, body: JSON.parse(bytes?.length ? bytes.toString("utf8") : "null") }; } } as unknown as ServerResponse;
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]),
    { headers: { "content-type": "application/json" }, method, url: path }) as unknown as IncomingMessage;
  try {
    const handled = await dispatchRoutes(ROUTES, { req, res, url: new URL(`http://127.0.0.1${path}`), path, method, auth: OWNER,
      json: ((_res: unknown, status: number, sent: unknown) => { answered = { status, body: sent }; }) as never, readBody: (async () => body) as never });
    if (!handled) return { status: 404, body: { error: "not found" } };
  } catch (error) {
    return { status: Number((error as { status?: unknown }).status) || 500, body: { error: error instanceof Error ? error.message.slice(0, 300) : "could not save" } };
  }
  return answered ?? { status: 500, body: { error: "could not save" } };
}

const errorOf = (answer: RouteAnswer): string => {
  const error = (answer.body as { error?: unknown } | null)?.error;
  return typeof error === "string" && error.trim() ? error.slice(0, 300) : "That could not be changed.";
};
const shown = (value: unknown): string => value === undefined ? "default" : JSON.stringify(value).slice(0, 200);
const objectOf = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const oneLinePerSettingChange = (record: Record<string, unknown>, wanted: Record<string, unknown>): string => Object.entries(wanted).flatMap(([key, value]) => key === "features"
  ? Object.entries(objectOf(value)).map(([feature, on]) => `features.${feature}: ${shown(objectOf(record.features)[feature])} -> ${shown(on)}`)
  : [`${key}: ${shown(record[key])} -> ${shown(value)}`]).join("\n");
const NOT_ALLOWED = "The person did not allow this change, so nothing changed. Do not ask again in chat unless they bring it up.";
const snapshot = (record: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, shown(record[key])]));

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
    // Security: a bot others can see is changed only by one they can see too, so no words cross between audiences.
    const reachable = (bot: Target) => bot.id === from.id || peerAllowed({ visibility: from.visibility }, bot);
    const listed: Target[] = [...deps.bots(), ...deps.botsElsewhere().map((row) => ({ ...row, name: String(row.name ?? "") }))];
    const byId = listed.find((bot) => bot.id === wanted);
    if (byId) return reachable(byId) ? byId : `@${byId.name} is seen by different people than you, so change it in its own settings.`;
    const matches = listed.filter((bot) => reachable(bot) && bot.name.trim().toLowerCase() === wanted.toLowerCase());
    if (matches.length === 1) return matches[0]!;
    return matches.length ? `${matches.length} bots are named "${wanted}": pass the id from list_bots.` : `No bot "${wanted}": pass an id from list_bots.`;
  };

  async function settingsOf(target: Target): Promise<{ record: Record<string, unknown> } | { refused: RouteAnswer }> {
    const here = deps.bot(target.id);
    if (here) return { record: here as unknown as Record<string, unknown> };
    const answer = await deps.route(`/api/bots?messages=0&${ON_DEVICE_PARAM}=${encodeURIComponent(String((target as ListedRow).owner))}`, "GET");
    const found = ((answer.body as { bots?: Array<Record<string, unknown>> } | null)?.bots ?? []).find((bot) => bot.id === target.id);
    if (found) return { record: found };
    return { refused: answer.status === 200 ? { status: 404, body: { error: `@${target.name} is no longer on its device.` } } : answer };
  }

  async function describe(target: Target, record: Record<string, unknown>): Promise<string> {
    const settings = MANAGED_BOT_FIELDS.filter((field) => field !== "keepThreadModels").map((field) => `${field}: ${shown(record[field])}`).join("\n");
    return `@${target.name} (id ${target.id}):\n${settings}\n\nEngines and models for modelSelection {instanceId, model, effort}:\n${engineLines(await deps.engines())}`;
  }

  function appListing(): string {
    const config = deps.config();
    return MANAGED_APP_FIELDS.map((field) => `${field}: ${shown(config[field])}`).join("\n")
      + `\n\nfeatures you may set: ${[...FEATURE_FIELDS].join(", ")}. Theme, font and language of the screens: app_settings.`;
  }

  return {
    async internal(ctx: { method: string; path: string; res: ServerResponse; json: (res: ServerResponse, status: number, body: unknown) => void; botId: string; threadId: string; readBody: () => Promise<unknown>; ask: (request: AskFirstRequest) => Promise<AskFirstOutcome> }): Promise<typeof PASS | void> {
      if (ctx.path !== DUSK_MANAGE_PATH) return PASS;
      if (ctx.method !== "POST") return ctx.json(ctx.res, 405, { error: "method not allowed" });
      const parsed = bodySchema.safeParse(await ctx.readBody());
      if (!parsed.success) return ctx.json(ctx.res, 400, { error: "manage_dusk takes action get (bot), set_bot (bot, changes) or set_app (changes)." });
      const from = deps.bot(ctx.botId);
      if (!from) return ctx.json(ctx.res, 403, { error: "unknown sender" });
      const body = parsed.data;
      if (body.action === "get") {
        if (body.bot === undefined) return ctx.json(ctx.res, 200, { text: `${appListing()}\n\n${await describe(from, from as unknown as Record<string, unknown>)}` });
        const target = named(from, body.bot);
        if (typeof target === "string") return ctx.json(ctx.res, 404, { error: target });
        const read = await settingsOf(target);
        return "refused" in read ? ctx.json(ctx.res, read.refused.status, { error: errorOf(read.refused) }) : ctx.json(ctx.res, 200, { text: await describe(target, read.record) });
      }
      const keys = Object.keys(body.changes);
      const refused = deps.refusal(from.id, ctx.threadId, body.action === "set_bot" && keys.includes("soul"));
      if (refused) return ctx.json(ctx.res, 403, { error: refused });
      if (deps.frozen()) return ctx.json(ctx.res, 409, { error: "dusk bot is moving or restoring this workspace; try again when it is done." });
      if (!keys.length) return ctx.json(ctx.res, 400, { error: "changes is empty: name the settings to change." });
      if (body.action === "set_app") {
        const off = keys.filter((key) => !(MANAGED_APP_FIELDS as readonly string[]).includes(key));
        const features = body.changes.features;
        const offFeatures = features && typeof features === "object" && !Array.isArray(features) ? Object.keys(features).filter((key) => !FEATURE_FIELDS.has(key)) : [];
        if (off.length || offFeatures.length) {
          return ctx.json(ctx.res, 403, { error: `Not changeable by a bot: ${[...off, ...offFeatures.map((key) => `features.${key}`)].join(", ")}. Keys, sign-in, safety, billing and computer settings stay with the person in Settings.` });
        }
        const asked = Object.entries(objectOf(features)).some(([key, value]) => widensAppReach(key, value))
          ? await ctx.ask({ tool: DUSK_SETTINGS_CARD, subject: APP_SETTINGS_TITLE, change: oneLinePerSettingChange(deps.config(), body.changes) }) : undefined;
        if (asked === "deny") return ctx.json(ctx.res, 403, { error: NOT_ALLOWED });
        const before = snapshot(deps.config(), keys);
        const answer = await deps.route("/api/config", "PATCH", body.changes);
        if (answer.status < 200 || answer.status >= 300) return ctx.json(ctx.res, answer.status, { error: errorOf(answer) });
        const summary = keys.map((key) => `${key}: ${before[key]} -> ${shown(deps.config()[key])}`).join("; ");
        deps.decided({ threadId: ctx.threadId, botId: from.id, botName: from.name, tool: "manage_dusk", summary: `app: ${summary}`, asked });
        return ctx.json(ctx.res, 200, { text: `Changed the app's settings (${summary}). Tell the person in one line.` });
      }
      const target = named(from, body.bot);
      if (typeof target === "string") return ctx.json(ctx.res, 404, { error: target });
      const off = keys.filter((key) => !(MANAGED_BOT_FIELDS as readonly string[]).includes(key));
      if (off.length) {
        return ctx.json(ctx.res, 403, { error: `Not changeable by a bot: ${off.join(", ")}. Permissions, sharing, who it talks to, what it sends, its computer and its keys stay with the person in its settings.` });
      }
      const read = await settingsOf(target);
      if ("refused" in read) return ctx.json(ctx.res, read.refused.status, { error: `${errorOf(read.refused)} Nothing was changed.` });
      const { record } = read;
      const asked = Object.entries(body.changes).some(([key, value]) => widensBotReach(key, value))
        ? await ctx.ask({ tool: DUSK_SETTINGS_CARD, subject: `@${target.name}`, change: oneLinePerSettingChange(record, body.changes) }) : undefined;
      if (asked === "deny") return ctx.json(ctx.res, 403, { error: NOT_ALLOWED });
      const before = snapshot(record, keys);
      const answer = await deps.route(`/api/bots/${encodeURIComponent(target.id)}`, "PATCH", body.changes);
      if (answer.status < 200 || answer.status >= 300) return ctx.json(ctx.res, answer.status, { error: errorOf(answer) });
      const after = (deps.bot(target.id) ?? objectOf(answer.body).bot ?? record) as Record<string, unknown>;
      const summary = keys.filter((key) => key !== "keepThreadModels").map((key) => `${key}: ${before[key]} -> ${shown(after[key])}`).join("; ");
      deps.decided({ threadId: ctx.threadId, botId: from.id, botName: from.name, tool: "manage_dusk", summary: `@${target.name}: ${summary}`, asked });
      return ctx.json(ctx.res, 200, { text: `Changed @${target.name} (${summary}). It applies from its next turn. Tell the person in one line.` });
    },
  };
}
