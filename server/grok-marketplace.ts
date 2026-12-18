// Security: Grok Bot's marketplace API is unpublished; only its signed-out public calls are made, with no cookies or
// account and no redirects, and the signed recipe address is used once, never kept or logged.
import { z } from "zod";

import {
  grokBotLink, grokListingSchema, grokMarketplacePackage, grokRecipeSchema, writtenCron,
  type GrokBotLink, type GrokListing, type GrokMarketplaceErrorCode, type GrokRecipe, type GrokRecipeRoutine, type GrokReview, type RoutineCron,
} from "../shared/grok-marketplace.ts";
import { PackageFormatError, type PackageDocument } from "../shared/package-format.ts";
import { normalizeCronSchedule } from "../shared/routine-schedule.ts";

const API = "https://api2.cursor.sh/aiserver.v1.GrokBotService/";
const TEMPLATE_HOST = "grok-bot-marketplace-public-assets.s3.us-east-1.amazonaws.com";
const MAX_BYTES = 1_000_000;
const MAX_LIST_PAGES = 10;
const HEADERS = { "user-agent": "Mozilla/5.0", accept: "application/json" };

const MESSAGES: Record<GrokMarketplaceErrorCode, string> = {
  bad_link: "That Grok Bot link is not a marketplace page or a grokbot:// share link.",
  not_listed: "No public marketplace recipe found. This bot needs a Grok account.",
  changed: "The Grok Bot marketplace sent something dusk bot can't read. It may have changed.",
  too_large: "This Grok Bot recipe is too large to import.",
  unavailable: "The Grok Bot marketplace could not be reached. Try again in a moment.",
};

export class GrokMarketplaceError extends Error {
  readonly code: GrokMarketplaceErrorCode;
  constructor(code: GrokMarketplaceErrorCode) {
    super(MESSAGES[code]);
    this.name = "GrokMarketplaceError";
    this.code = code;
  }
}

type Fetcher = typeof fetch;

async function readJson(response: Response): Promise<unknown> {
  if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) throw new GrokMarketplaceError("too_large");
  const raw = await response.text();
  if (Buffer.byteLength(raw) > MAX_BYTES) throw new GrokMarketplaceError("too_large");
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new GrokMarketplaceError("changed");
  }
}

async function get(fetcher: Fetcher, url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetcher(url, { ...init, headers: { ...HEADERS, ...init.headers }, redirect: "error", credentials: "omit", signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new GrokMarketplaceError("unavailable");
  }
}

async function rpc(fetcher: Fetcher, method: string, body: unknown): Promise<unknown> {
  const response = await get(fetcher, `${API}${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (response.status === 404) return null;
  if (!response.ok) throw new GrokMarketplaceError("unavailable");
  return readJson(response);
}

function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new GrokMarketplaceError("changed");
  return result.data;
}

const listingReply = z.object({ listing: grokListingSchema, templateGetUrl: z.string() });
const catalogEntry = z.object({ slug: z.string(), shareId: z.string() });
const catalogPage = z.object({
  featuredListings: z.array(catalogEntry).optional(),
  listings: z.array(catalogEntry).optional(),
  nextPageToken: z.string().optional(),
});

async function slugForShare(fetcher: Fetcher, shareId: string): Promise<string> {
  let pageToken = "";
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const value = await rpc(fetcher, "ListPublicGrokBotMarketplaceListings", { pageSize: 100, pageToken });
    if (value === null) throw new GrokMarketplaceError("unavailable");
    const catalog = parsed(catalogPage, value);
    const found = [...catalog.featuredListings ?? [], ...catalog.listings ?? []].find((entry) => entry.shareId === shareId);
    if (found) return found.slug;
    if (!catalog.nextPageToken) break;
    pageToken = catalog.nextPageToken;
  }
  throw new GrokMarketplaceError("not_listed");
}

function templateUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new GrokMarketplaceError("changed");
  }
  if (url.protocol !== "https:" || url.hostname !== TEMPLATE_HOST || url.port || url.username || url.password || !url.pathname.startsWith("/templates/")) {
    throw new GrokMarketplaceError("changed");
  }
  return url.href;
}

export async function fetchGrokMarketplaceBot(link: GrokBotLink, fetcher: Fetcher = fetch): Promise<{ listing: GrokListing; recipe: GrokRecipe }> {
  const slug = "slug" in link ? link.slug : await slugForShare(fetcher, link.shareId);
  const value = await rpc(fetcher, "GetPublicGrokBotMarketplaceListing", { slug });
  if (value === null) throw new GrokMarketplaceError("not_listed");
  const { listing, templateGetUrl } = parsed(listingReply, value);
  if (listing.slug !== slug || ("shareId" in link && listing.shareId !== link.shareId)) throw new GrokMarketplaceError("not_listed");
  const response = await get(fetcher, templateUrl(templateGetUrl));
  if (!response.ok) throw new GrokMarketplaceError("unavailable");
  return { listing, recipe: parsed(grokRecipeSchema, await readJson(response)) };
}

export type ScheduleWriter = (prompt: string) => Promise<string>;

function cronIn(expression: string, timeZone: string): string | null {
  try {
    return normalizeCronSchedule({ type: "cron", expression, timeZone }).expression;
  } catch {
    return null;
  }
}

export function schedulePrompt(routine: GrokRecipeRoutine): string {
  return [
    "A routine from another app describes when it runs in words. Read when it runs.",
    `Name: ${routine.name}`,
    `Description: ${routine.description}`,
    `Instructions (start): ${routine.content.slice(0, 1_500)}`,
    "",
    "Reply with only a 5-field cron expression (minute hour day-of-month month day-of-week) in the person's local time.",
    "Reply NONE if it asks the person to choose the time, or names no time.",
  ].join("\n");
}

export async function grokRoutineCron(recipe: GrokRecipe, timeZone: string, write: ScheduleWriter | null):
  Promise<Array<RoutineCron | null>> {
  return Promise.all(recipe.routines.map(async (routine) => {
    const written = writtenCron(routine);
    const fromText = written ? cronIn(written, timeZone) : null;
    if (fromText) return { expression: fromText, timing: "text" as const };
    if (!write) return null;
    const reply = (await write(schedulePrompt(routine)).catch(() => "")).trim().split("\n")[0]!.replace(/`/g, "").trim();
    const fromWords = /^none$/i.test(reply) ? null : cronIn(reply, timeZone);
    return fromWords ? { expression: fromWords, timing: "words" as const } : null;
  }));
}

export async function grokMarketplaceImport(input: string, options: { timeZone: string; write: ScheduleWriter | null; fetcher?: Fetcher }):
  Promise<{ document: PackageDocument; review: GrokReview }> {
  const link = grokBotLink(input);
  if (!link) throw new GrokMarketplaceError("bad_link");
  const { listing, recipe } = await fetchGrokMarketplaceBot(link, options.fetcher);
  const cronByRoutineIndex = await grokRoutineCron(recipe, options.timeZone, options.write);
  try {
    return grokMarketplacePackage(recipe, listing, { timeZone: options.timeZone, cronByRoutineIndex });
  } catch (error) {
    throw new GrokMarketplaceError(error instanceof PackageFormatError && error.code === "too_large" ? "too_large" : "changed");
  }
}
