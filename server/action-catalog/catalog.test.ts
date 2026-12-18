import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import en from "../../src/locales/en.json" with { type: "json" };
import { ACTION_CATALOG, BORDERLINE, NOT_ACTIONS, findAction } from "./index.ts";

const SERVER = new URL("..", import.meta.url).pathname;
const RAIL_PANES = [
  "settings.section.general", "settings.voice.title", "settings.pane.artifacts", "settings.grok.group.phone", "settings.simple.page.computer",
  "settings.pane.permissions", "settings.w6.pane.vault", "settings.pane.models", "settings.pane.usage", "settings.simple.page.updates", "settings.pane.advanced",
] as const;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "testing" || entry.name === "action-catalog" ? [] : sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.includes(".test.") ? [path] : [];
  });
}

const escape = (text: string) => text.replace(/[.*+?^()|[\]\\{}$]/g, "\\$&");

interface SourceRoute { shown: string; matches: RegExp }

function serverRoutes(): SourceRoute[] {
  const found = new Map<string, RegExp>();
  for (const file of sourceFiles(SERVER)) {
    const text = readFileSync(file, "utf8");
    const constants = new Map([...text.matchAll(/const ([A-Z_][A-Z0-9_]*) = "(\/api\/[^"]*)"/g)].map((m) => [m[1]!, m[2]!]));
    for (const m of text.matchAll(/["'`](?:(?:GET|POST|PUT|PATCH|DELETE) )?(\/api\/[^"'`\s?$]*)/g)) {
      const path = m[1]!;
      const after = text.slice(m.index + m[0].length);
      if (path.endsWith("/") && /^["'`]\.length/.test(after)) found.set(path, new RegExp(`^${escape(path)}[^/]+$`));
      if (path.endsWith("/") || after.startsWith("$")) continue;
      found.set(path, new RegExp(`^${escape(path)}$`));
    }
    for (const m of text.matchAll(/`(\$\{[A-Z_][A-Z0-9_]*\}[^`\s?]*|\/api\/[^`\s?]*)`/g)) {
      const path = m[1]!.replace(/^\$\{([A-Z_][A-Z0-9_]*)\}/, (whole, name: string) => constants.get(name) ?? whole).replace(/(?<!\/)\$\{[^}]+\}.*$/, "");
      if (!path.startsWith("/api/")) continue;
      found.set(path, new RegExp(`^${path.split(/\$\{[^}]+\}/).map(escape).join("[^/]+")}$`));
    }
    for (const m of text.matchAll(/\/(\^\\\/api\\\/(?:\\.|\[[^\]\n]*\]|[^/\\[\n])*\$)\/[a-z]*/g)) {
      found.set(m[1]!.slice(1, -1).replaceAll("\\/", "/"), new RegExp(m[1]!));
    }
  }
  return [...found].map(([shown, matches]) => ({ shown, matches }));
}

const SAMPLES: Record<string, string> = {
  accountId: "0123456789abcdef", address: "ada@example.com", app: "github", computerId: "0123456789ab", docId: "d_0123456789ab",
  flowId: "00000000-0000-4000-8000-000000000000", generation: "abcdefgh", handle: "0123456789abcdef0123456789abcdef", index: "0",
  packageId: "00000000-0000-4000-8000-000000000000", pageId: "abcdefghij0123456789", personId: "p_0123456789abcdefghijkl",
  platform: "telegram", requestId: "abcdefghijklmnop", step: "step-000001.jpg",
};
const samplePath = (path: string) => path.replace(/:([A-Za-z]+)/g, (_, name: string) => SAMPLES[name] ?? "x1");

describe("the Action catalog", () => {
  const routes = serverRoutes();
  const handled = (path: string) => routes.some((route) => route.matches.test(samplePath(path)));

  it("names only routes the server has", () => {
    const missing = ACTION_CATALOG.filter((action) => !handled(action.path)).map((action) => `${action.id}: ${action.method} ${action.path}`);
    expect(missing).toEqual([]);
  });

  it("covers every server route, or says why a route is not an Action", () => {
    const covers = (left: (typeof NOT_ACTIONS)[number], shown: string) => "prefix" in left ? shown.startsWith(left.prefix) : shown === left.route;
    const stale = NOT_ACTIONS.filter((left) => !routes.some((route) => covers(left, route.shown)));
    expect(stale, "listed as not an Action, but the server has no such route").toEqual([]);
    const uncovered = routes
      .filter((route) => !ACTION_CATALOG.some((action) => route.matches.test(samplePath(action.path))))
      .filter((route) => !NOT_ACTIONS.some((left) => covers(left, route.shown)))
      .map((route) => route.shown)
      .sort();
    expect(uncovered, "add an entry to the Action catalog, or list the route in NOT_ACTIONS with the reason").toEqual([]);
  });

  it("keeps answering approval cards, typing secrets, confirming purchases and live screen control for the person", () => {
    const personOnly = (method: string, path: string) =>
      ACTION_CATALOG.filter((action) => action.method === method && action.path === path).every((action) => action.personOnly !== null);
    expect(personOnly("POST", "/api/threads/:id/respond")).toBe(true);
    expect(personOnly("POST", "/api/bots/:id/respond")).toBe(true);
    expect(personOnly("POST", "/api/bots/:id/secret-cards/:messageId/save")).toBe(true);
    expect(personOnly("POST", "/api/logins")).toBe(true);
    expect(personOnly("POST", "/api/computers")).toBe(true);
    expect(personOnly("POST", "/api/bots/:id/computer/control")).toBe(true);
    expect(personOnly("POST", "/api/bots/:id/computer/join")).toBe(true);
    expect(personOnly("POST", "/api/bots/:id/browser/action")).toBe(true);
    expect(findAction("card.respond")?.personOnly?.doneIn).toBeTruthy();
  });

  it("sends the person into Settings by a pane its rail shows", () => {
    const panes = new Set(RAIL_PANES.map((key) => en[key]));
    const places = ACTION_CATALOG.flatMap((action) => action.personOnly?.doneIn.startsWith("Settings → ") ? [action.personOnly.doneIn] : []);
    expect(places.length).toBeGreaterThan(5);
    expect(places.filter((place) => !panes.has(place.split(" → ")[1]!))).toEqual([]);
  });

  it("refuses a key typed into a settings change that isn't Person-only", () => {
    const decider = findAction("config.set-decider")!;
    expect(decider.input.safeParse({ decider: { model: "m1" } }).success).toBe(true);
    expect(decider.input.safeParse({ decider: { model: "m1", key: "sk-secret" } }).success).toBe(false);
    expect(findAction("config.set-key")!.input.safeParse({ xai: { key: "xai-secret" } }).success).toBe(true);
    expect(findAction("config.remove-key")!.input.safeParse({ xai: { key: "" } }).success).toBe(true);
    expect(findAction("config.remove-key")!.input.safeParse({ xai: { key: "xai-secret" } }).success).toBe(false);
  });

  it("takes no field an entry doesn't name, so an everyday entry can't carry a risky change", () => {
    const pin = findAction("bot.set-pinned")!;
    expect(pin.input.safeParse({ id: "b1", pinned: true }).success).toBe(true);
    expect(pin.input.safeParse({ id: "b1", pinned: true, approvalMode: "full" }).success).toBe(false);
    const features = findAction("config.set-features")!;
    expect(features.input.safeParse({ features: { quickUpdates: true } }).success).toBe(true);
    expect(features.input.safeParse({ features: { quickUpdates: true, browser: true } }).success).toBe(false);
  });

  it("asks first to turn a browser or X research on, and turns them off at once", () => {
    const asks = (id: string, input: Record<string, unknown>) => findAction(id)!.asksFirst(input);
    expect([asks("bot.set-browser", { browser: true }), asks("bot.set-browser", { browser: false })]).toEqual([true, false]);
    expect([asks("bot.set-x-research", { xResearch: true }), asks("bot.set-x-research", { xResearch: false })]).toEqual([true, false]);
    expect([asks("config.set-browser-feature", { features: { browser: true } }), asks("config.set-browser-feature", { features: { browser: false } })]).toEqual([true, false]);
    expect(asks("bot.set-cwd", { cwd: "/tmp" })).toBe(true);
    expect(asks("thread.set-title", { title: "x" })).toBe(false);
  });

  it("gives every entry a unique id, and decides each borderline entry in one place", () => {
    const ids = ACTION_CATALOG.map((action) => action.id);
    expect(ids.length).toBe(new Set(ids).size);
    expect(Object.keys(BORDERLINE).filter((id) => !ids.includes(id))).toEqual([]);
    expect(findAction("folder.delete")?.risk).toBe("everyday");
  });
});
