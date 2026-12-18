import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { GrokMarketplaceError, grokMarketplaceImport } from "./grok-marketplace.ts";

const API = "https://api2.cursor.sh/aiserver.v1.GrokBotService/";
const SIGNED = "https://grok-bot-marketplace-public-assets.s3.us-east-1.amazonaws.com/templates/100-200?X-Amz-Expires=900&X-Amz-Signature=abc";
const recipe = (slug: string) => readFileSync(join(import.meta.dirname, "fixtures", "grok-marketplace", `${slug}.json`), "utf8");
const listing = { slug: "inbox-helper", name: "Inbox Helper", shareId: "SyntheticShareId00001", creator: { name: "Example Creator" }, category: "Personal" };

interface Call { url: string; init: RequestInit }

function marketplace(options: { templateUrl?: string; catalog?: unknown; recipeBody?: string } = {}) {
  const calls: Call[] = [];
  const fetcher = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (url === `${API}GetPublicGrokBotMarketplaceListing`) {
      return JSON.parse(String(init.body)).slug === listing.slug
        ? json({ listing, templateGetUrl: options.templateUrl ?? SIGNED })
        : json({ code: "not_found" }, 404);
    }
    if (url === `${API}ListPublicGrokBotMarketplaceListings`) {
      return json(options.catalog ?? { featuredListings: [{ slug: "bot-builder", shareId: "SyntheticShareId00002" }], listings: [{ slug: listing.slug, shareId: listing.shareId }] });
    }
    if (url === (options.templateUrl ?? SIGNED)) return new Response(options.recipeBody ?? recipe("inbox-helper"));
    throw new Error(`unexpected request to ${url}`);
  }) as typeof fetch;
  return { calls, fetcher };
}

const code = (promise: Promise<unknown>) => promise.then(() => "none", (error: unknown) => (error instanceof GrokMarketplaceError ? error.code : String(error)));

describe("importing from the Grok Bot marketplace", () => {
  it("previews a marketplace page signed out: no cookies, no redirects, the signed address fetched exactly as given", async () => {
    const { calls, fetcher } = marketplace();
    const { document, review } = await grokMarketplaceImport("https://grok.com/marketplace/bots/inbox-helper", { timeZone: "Europe/Berlin", write: null, fetcher });
    expect(document.package.agents[0]!.name).toBe("Inbox Helper");
    expect(review.creator).toBe("Example Creator");
    expect(calls.map((call) => call.url)).toEqual([`${API}GetPublicGrokBotMarketplaceListing`, SIGNED]);
    for (const call of calls) {
      expect(call.init.redirect).toBe("error");
      expect(call.init.credentials).toBe("omit");
      expect(new Headers(call.init.headers).has("cookie")).toBe(false);
    }
  });

  it("finds a grokbot:// share id on the public marketplace and previews the same bot", async () => {
    const { fetcher } = marketplace();
    const byPage = await grokMarketplaceImport("https://grok.com/marketplace/bots/inbox-helper", { timeZone: "UTC", write: null, fetcher });
    const byShare = await grokMarketplaceImport("grokbot://app/v1/bot-template?id=SyntheticShareId00001", { timeZone: "UTC", write: null, fetcher });
    expect(byShare).toEqual(byPage);
  });

  it("stops at a share id the marketplace doesn't list, before any recipe is fetched", async () => {
    const { calls, fetcher } = marketplace();
    expect(await code(grokMarketplaceImport("grokbot://app/v1/bot-template?id=NotARealShareId000000", { timeZone: "UTC", write: null, fetcher }))).toBe("not_listed");
    expect(calls.map((call) => call.url)).toEqual([`${API}ListPublicGrokBotMarketplaceListings`]);
    expect(new GrokMarketplaceError("not_listed").message).toBe("No public marketplace recipe found. This bot needs a Grok account.");
  });

  it("refuses a recipe address on another host, and a recipe of another shape", async () => {
    const elsewhere = marketplace({ templateUrl: "https://example.com/templates/1" });
    expect(await code(grokMarketplaceImport("https://grok.com/marketplace/bots/inbox-helper", { timeZone: "UTC", write: null, fetcher: elsewhere.fetcher }))).toBe("changed");
    expect(elsewhere.calls).toHaveLength(1);
    const reshaped = marketplace({ recipeBody: JSON.stringify({ profile: { name: "X" } }) });
    expect(await code(grokMarketplaceImport("https://grok.com/marketplace/bots/inbox-helper", { timeZone: "UTC", write: null, fetcher: reshaped.fetcher }))).toBe("changed");
  });

  it("schedules a routine from its words through the background model, and leaves one that asks for a time without one", async () => {
    const { fetcher } = marketplace();
    const replies = ["0 8 * * 1-5", "NONE", "not a schedule"];
    let asked = 0;
    const { document, review } = await grokMarketplaceImport("https://grok.com/marketplace/bots/inbox-helper", {
      timeZone: "America/Chicago", write: async () => replies[asked++]!, fetcher,
    });
    expect(asked).toBe(3);
    expect(document.package.routines!.map((routine) => routine.schedule)).toEqual([
      { type: "cron", expression: "0 8 * * 1-5", timeZone: "America/Chicago" },
      { type: "cron", expression: "0 9 * * *", timeZone: "America/Chicago" },
      { type: "cron", expression: "0 9 * * *", timeZone: "America/Chicago" },
    ]);
    expect(review.routines.map((routine) => routine.timing)).toEqual(["words", "none", "none"]);
  });

  it("reads a schedule written in the routine itself without asking the model", async () => {
    const { fetcher } = marketplace({ recipeBody: recipe("bot-builder") });
    let asked = 0;
    const { document, review } = await grokMarketplaceImport("https://grok.com/marketplace/bots/inbox-helper", {
      timeZone: "Asia/Tokyo", write: async () => { asked += 1; return "NONE"; }, fetcher,
    });
    expect(asked).toBe(0);
    expect(document.package.routines![0]!.schedule).toEqual({ type: "cron", expression: "44 8 * * 1-5", timeZone: "Asia/Tokyo" });
    expect(review.routines.map((routine) => routine.timing)).toEqual(["text", "text"]);
  });
});
