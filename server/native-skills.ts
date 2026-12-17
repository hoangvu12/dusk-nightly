import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { DESCRIPTION_MAX, isSkillName, readSkillFrontmatter, SKILL_FILE_MAX_BYTES } from "../shared/skill-md.ts";
import {
  nativeSkillFolders, piAgentDir, piSettingsSkillFolders, readFileNoFollow, type ImportedSkillView, type SkillTurnEngine,
} from "./imported-skills.ts";
import { entryExistsWithoutFollowing } from "./skill-storage.ts";
import type { SkillListing } from "./skills.ts";

export interface NativeSkill extends ImportedSkillView {
  /** The skills folder it was found in. */
  source: string;
  sha256: string;
}

/** Claude Code (2.1.304) loads `.claude/skills` from a turn's folder and each folder above it, up to the nearest git
 * root, and never the home folder's, which holds the person's own skills. */
function projectSkillFolders(cwd: string, home: string): string[] {
  const folders: string[] = [];
  for (let at = resolve(cwd); at !== resolve(home); at = dirname(at)) {
    folders.push(join(at, ".claude", "skills"));
    if (entryExistsWithoutFollowing(join(at, ".git")) || dirname(at) === at) break;
  }
  return folders;
}

function readJsonObject(path: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Pi (1.5.2) cannot ask over RPC whether to trust a folder: it trusts one only by the nearest entry of its trust.json,
 * else by a defaultProjectTrust of "always". */
function piTrusts(cwd: string, agentDir: string): boolean {
  const trust = readJsonObject(join(agentDir, "trust.json"));
  for (let at = cwd; ; at = dirname(at)) {
    const decision = trust?.[at];
    if (typeof decision === "boolean") return decision;
    if (dirname(at) === at) break;
  }
  return readJsonObject(join(agentDir, "settings.json"))?.defaultProjectTrust === "always";
}

/** In a folder it trusts, Pi (1.5.2) also loads the skills paths of `.pi/settings.json`, `.pi/skills`, and `.agents/skills`
 * from the folder and each one above it up to the nearest git root; these win a name over the person's own. */
function piProjectSkillFolders(cwd: string, agentDir: string, home: string): string[] {
  const start = resolve(cwd);
  if (!piTrusts(start, agentDir)) return [];
  let gitRoot: string | null = null;
  for (let at = start; !gitRoot && dirname(at) !== at; at = dirname(at)) if (entryExistsWithoutFollowing(join(at, ".git"))) gitRoot = at;
  const agents: string[] = [];
  for (let at = start; ; at = dirname(at)) {
    if (at !== resolve(home)) agents.push(join(at, ".agents", "skills"));
    if (at === gitRoot || dirname(at) === at) break;
  }
  return [...piSettingsSkillFolders(join(start, ".pi"), home), join(start, ".pi", "skills"), ...agents];
}

/** A skill folder may be a link, as the engine follows it; SKILL.md itself must be a plain file of a skill's size. As in
 * Claude Code (2.1.304), the folder names the command, frontmatter is optional, and `user-invocable: false` keeps a
 * skill out of `/`. */
function readNativeSkill(root: string, name: string): NativeSkill | null {
  const folder = join(root, name);
  const file = join(folder, "SKILL.md");
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > SKILL_FILE_MAX_BYTES) return null;
  } catch {
    return null;
  }
  const text = readFileNoFollow(file)?.toString("utf8");
  if (!text) return null;
  const frontmatter = readSkillFrontmatter(text);
  if (/^(?:false|no|off|0)$/i.test(frontmatter?.fields["user-invocable"] ?? "")) return null;
  const firstParagraph = (frontmatter?.body ?? text).trim().split(/\r?\n\s*\r?\n/)[0]!.replace(/\s+/g, " ");
  const description = (frontmatter?.fields.description || firstParagraph).slice(0, DESCRIPTION_MAX);
  return { name, description, folder, file, source: root, sha256: createHash("sha256").update(text).digest("hex") };
}

/** The skills an engine loads by itself for turns in `cwd` (null: no folder of its own), read only. The person's own
 * folder wins a name, as in Claude Code, then the nearer project folder. */
export function nativeSkills(
  engine: SkillTurnEngine,
  options: { claudeUserSkills: boolean; cwd: string | null; home?: string },
): NativeSkill[] {
  const home = options.home ?? homedir();
  const user = nativeSkillFolders(engine, options);
  const roots = !options.cwd ? user
    : engine.driverKind === "claudeAgent" ? [...user, ...projectSkillFolders(options.cwd, home)]
    : engine.driverKind === "piAgent" ? [...piProjectSkillFolders(options.cwd, piAgentDir(engine, options), home), ...user]
    : user;
  const seen = new Set<string>();
  return roots.flatMap((root) => {
    let names: string[];
    try {
      names = readdirSync(root).filter(isSkillName).sort();
    } catch {
      return [];
    }
    return names.flatMap((name) => {
      if (seen.has(name)) return [];
      const skill = readNativeSkill(root, name);
      if (!skill) return [];
      seen.add(name);
      return [skill];
    });
  });
}

/** One bot's switch for a skill its engine loads by itself, or "engine-wide" when the engine cannot leave it out for one bot. */
export type NativeSwitch = "on" | "off" | "engine-wide";

export function nativeSkillListing(skill: NativeSkill, state: NativeSwitch): SkillListing & { origin: "native"; engineWide?: true } {
  return {
    name: skill.name,
    description: skill.description,
    enabled: state !== "off",
    ...(state === "engine-wide" ? { engineWide: true as const } : {}),
    editable: false,
    source: skill.source,
    sha256: skill.sha256,
    importedAt: "",
    warnings: [],
    skippedFiles: [],
    origin: "native",
  };
}

export function readNativeSkillFile(skill: NativeSkill): string | null {
  return readFileNoFollow(skill.file)?.toString("utf8") ?? null;
}
