import { z } from "zod";

import { clip, notesSkillTemplate, oneLine, uniqueSlug } from "./grok-import.ts";
import {
  PACKAGE_FORMAT, PACKAGE_VERSION, PackageFormatError, parsePackageDocument, SEED_FILE_MAX_BYTES, utf8Bytes,
  type PackageDocument, type PackageRoutineSchedule,
} from "./package-format.ts";
import { scanSkillText } from "./skill-md.ts";
import { MAUS_COLOR_NAMES, type MausColor } from "./wire.ts";

export type GrokBotLink = { slug: string } | { shareId: string };

export type GrokMarketplaceErrorCode = "bad_link" | "not_listed" | "changed" | "too_large" | "unavailable";

const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const SHARE_ID = /^[A-Za-z0-9_-]{21}$/;

const GROK_HOSTS = new Set(["grok.com", "www.grok.com"]);

function parsedUrl(input: string): URL | null {
  try {
    return new URL(input.trim());
  } catch {
    return null;
  }
}

export function isGrokAddress(input: string): boolean {
  const url = parsedUrl(input);
  return url !== null && (url.protocol === "grokbot:" || GROK_HOSTS.has(url.hostname));
}

export function grokBotLink(input: string): GrokBotLink | null {
  const url = parsedUrl(input);
  if (!url || url.username || url.password || url.port) return null;
  if (url.protocol === "grokbot:") {
    const ids = url.searchParams.getAll("id");
    return url.host === "app" && url.pathname === "/v1/bot-template" && ids.length === 1 && SHARE_ID.test(ids[0]!) ? { shareId: ids[0]! } : null;
  }
  const parts = url.pathname.split("/").filter(Boolean);
  return url.protocol === "https:" && GROK_HOSTS.has(url.hostname) && parts.length === 3 &&
    parts[0] === "marketplace" && parts[1] === "bots" && SLUG.test(parts[2]!) ? { slug: parts[2]! } : null;
}

export const grokMarketplacePage = (slug: string) => `https://grok.com/marketplace/bots/${slug}`;

export const grokListingSchema = z.object({
  slug: z.string().regex(SLUG),
  name: z.string().min(1),
  shareId: z.string().regex(SHARE_ID),
  creator: z.object({ name: z.string().trim().min(1).max(100) }),
  category: z.string().optional(),
  categories: z.array(z.string()).optional(),
});
export type GrokListing = z.output<typeof grokListingSchema>;

export const grokRecipeSchema = z.object({
  profile: z.object({
    name: z.string().trim().min(1),
    description: z.string(),
    title: z.string().optional(),
    avatarColor: z.string(),
    avatarShape: z.string(),
  }),
  memory: z.array(z.object({ content: z.string(), kind: z.enum(["profile", "log"]), createdAt: z.string().optional() })),
  skills: z.array(z.object({ name: z.string(), description: z.string(), content: z.string() })),
  routines: z.array(z.object({ name: z.string(), slug: z.string(), description: z.string(), content: z.string() })),
  plugins: z.array(z.object({ name: z.string(), pluginId: z.string(), description: z.string().optional() })),
  gettingStarted: z.object({ skill: z.string() }).optional(),
});
export type GrokRecipe = z.output<typeof grokRecipeSchema>;
export type GrokRecipeRoutine = GrokRecipe["routines"][number];

/** How dusk bot read a routine's time: a cron written in its text, its words read by the background model, or none. */
export type GrokRoutineTiming = "text" | "words" | "none";

export interface RoutineCron { expression: string; timing: Exclude<GrokRoutineTiming, "none"> }

export interface GrokRoutineReview { key: string; name: string; timing: GrokRoutineTiming; shipsDisabled: boolean }

/** What a Grok marketplace import brings and leaves behind, for the preview beside the package it built. */
export interface GrokReview {
  pageUrl: string;
  creator: string;
  avatarShape: string;
  memories: { profile: number; log: number };
  plugins: string[];
  routines: GrokRoutineReview[];
  toolMentions: Array<{ kind: "skill" | "memory"; name: string; tools: string[] }>;
  /** Skills the package scan flagged: they arrive off, the rest are switched on at Add. */
  flaggedSkills: string[];
  startingSkill?: string;
}

export const GROK_TOOLS = [
  "CreateAgent", "SendToAgent", "SendToUser", "InstallPlugin", "SearchPlugins", "AuthenticateMcpServer",
  "GetMcpServerStatus", "CloudAgent", "ListMachines", "CopyToBox",
] as const;

const GROK_COLORS: Record<string, MausColor> = { magenta: "pink", violet: "purple", gray: "silver", grey: "silver", black: "chrome" };
const LOG_NOTE = "memory/grok-bot-log.md";
const NO_TIME_CRON = "0 9 * * *";

export function writtenCron(routine: Pick<GrokRecipeRoutine, "content" | "description">): string | null {
  for (const text of [routine.content, routine.description]) {
    const found = /^\s*Schedule:\s*(\S+(?:\s+\S+){4})/m.exec(text) ?? /\bcron\s+`([^`]+)`/i.exec(text);
    if (found) return found[1]!.trim();
  }
  return null;
}

const shipsDisabled = (routine: GrokRecipeRoutine) => /ships disabled|disabled by default/i.test(`${routine.description}\n${routine.content}`);

function toolsIn(text: string): string[] {
  return GROK_TOOLS.filter((tool) => new RegExp(`\\b${tool}\\b`).test(text));
}

function memoryText(entries: GrokRecipe["memory"], heading: string): string {
  return `# ${heading}\n\n${entries.map((entry) => `${entry.createdAt ? `[${entry.createdAt}] ` : ""}${entry.content.trim()}`).join("\n\n")}\n`;
}

export function grokMarketplacePackage(
  recipe: GrokRecipe,
  listing: GrokListing,
  options: { timeZone: string; cronByRoutineIndex: ReadonlyArray<RoutineCron | null> },
): { document: PackageDocument; review: GrokReview } {
  const { profile } = recipe;
  const name = clip(oneLine(profile.name), 100);
  const agentKey = uniqueSlug(listing.slug, "grok-bot", new Set(), 60);
  const description = profile.description.trim();
  const pageUrl = grokMarketplacePage(listing.slug);

  const skillNames = new Set<string>();
  const skillSlugs = new Map<string, string>();
  const skills = recipe.skills.flatMap((skill) => {
    const entry = notesSkillTemplate({ name: skill.name, description: skill.description, instructions: skill.content }, skillNames);
    if (!entry) return [];
    skillSlugs.set(skill.name, entry.name);
    return [{ ...entry, source: pageUrl }];
  });

  const routineKeys = new Set<string>();
  const routineReviews: GrokRoutineReview[] = [];
  const routines = recipe.routines.map((routine, index) => {
    const key = uniqueSlug(routine.slug || routine.name, `routine-${index + 1}`, routineKeys);
    const cron = options.cronByRoutineIndex[index] ?? null;
    const schedule: PackageRoutineSchedule = { type: "cron", expression: cron?.expression ?? NO_TIME_CRON, timeZone: options.timeZone };
    routineReviews.push({ key, name: clip(oneLine(routine.name) || key, 80), timing: cron?.timing ?? "none", shipsDisabled: shipsDisabled(routine) });
    return {
      key, name: clip(oneLine(routine.name) || key, 80), agent: agentKey, prompt: routine.content.trim().slice(0, 20_000) || routine.description,
      runOn: "maus" as const, schedule, durationMinutes: 30, enabledAfterInstall: false,
    };
  });

  const profileMemory = recipe.memory.filter((entry) => entry.kind === "profile" && entry.content.trim());
  const logMemory = recipe.memory.filter((entry) => entry.kind === "log" && entry.content.trim());
  const seed: Record<string, string> = {
    ...(profileMemory.length ? { "MEMORY.md": memoryText(profileMemory, `${name}: memory`) } : {}),
    ...(logMemory.length ? { [LOG_NOTE]: memoryText(logMemory, `${name}: log from Grok Bot`) } : {}),
  };
  if (Object.values(seed).some((text) => utf8Bytes(text) > SEED_FILE_MAX_BYTES)) throw new PackageFormatError("too_large", "This bot's memory is too large to import");

  const appKeys = new Set<string>();
  const apps = recipe.plugins.slice(0, 30).map((plugin, index) => ({
    slug: uniqueSlug(plugin.name, `app-${index + 1}`, appKeys),
    label: clip(oneLine(plugin.name) || `App ${index + 1}`, 100),
    reason: clip(oneLine(plugin.description ?? "") || oneLine(plugin.name) || `App ${index + 1}`, 240),
  }));

  const toolMentions: GrokReview["toolMentions"] = [
    ...recipe.skills.flatMap((skill) => {
      const tools = toolsIn(`${skill.name}\n${skill.description}\n${skill.content}`);
      return tools.length ? [{ kind: "skill" as const, name: skillSlugs.get(skill.name) ?? skill.name, tools }] : [];
    }),
    ...recipe.memory.flatMap((entry, index) => {
      const tools = toolsIn(entry.content);
      return tools.length ? [{ kind: "memory" as const, name: String(index + 1), tools }] : [];
    }),
  ];

  const color = (MAUS_COLOR_NAMES as readonly string[]).includes(profile.avatarColor)
    ? profile.avatarColor as MausColor
    : GROK_COLORS[profile.avatarColor] ?? "blue";
  const summary = clip(description || name, 2_000);
  const title = profile.title?.trim() ? clip(oneLine(profile.title), 200) : undefined;
  const document = parsePackageDocument({
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    package: {
      id: `grok-${listing.slug}`.slice(0, 80).replace(/-+$/, ""),
      release: "1.0.0",
      name,
      tagline: clip(oneLine(summary), 160),
      summary,
      category: clip(oneLine(listing.category ?? "") || "Grok Bot", 80),
      ...(listing.categories?.length ? { tags: listing.categories.slice(0, 30).map((tag) => clip(oneLine(tag), 80)).filter(Boolean) } : {}),
      author: { name: listing.creator.name, url: pageUrl },
      license: "Grok Bot marketplace terms",
      outcomes: [clip(oneLine(summary), 240)],
      setupMinutes: 5,
      requirements: { apps, capabilities: [] },
      team: { name: clip(name, 60) },
      agents: [{
        key: agentKey,
        name,
        ...(title ? { title } : {}),
        ...(description ? { description: clip(description, 4_000), soul: clip(description, 4_000) } : {}),
        appearance: { color },
        ...(skills.length ? { skills: skills.map((skill) => skill.name) } : {}),
        ...(Object.keys(seed).length ? { seed: { memory: seed } } : {}),
      }],
      ...(routines.length ? { routines } : {}),
      ...(skills.length ? { skills: { version: 1, entries: skills } } : {}),
    },
  }, { trust: "file" });

  const startingSkill = recipe.gettingStarted ? skillSlugs.get(recipe.gettingStarted.skill) : undefined;
  return {
    document,
    review: {
      pageUrl,
      creator: listing.creator.name,
      avatarShape: profile.avatarShape,
      memories: { profile: profileMemory.length, log: logMemory.length },
      plugins: apps.map((app) => app.label),
      routines: routineReviews,
      toolMentions,
      flaggedSkills: skills.filter((skill) => scanSkillText(skill.instructions).length).map((skill) => skill.name),
      ...(startingSkill ? { startingSkill } : {}),
    },
  };
}

/** POST /api/team-library/grok: the package the preview shows and Add sends, with what it brings and leaves behind. */
export interface GrokImportReply { document: PackageDocument; grok: GrokReview }
