import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";
import { writeAppSettingsFileUnlessPresent } from "./home/app-settings-file.ts";
import { parseJson, type JsonObject } from "./schema.ts";

const jsonObjectSchema = z.record(z.string(), z.json());

/** Renames `features.skillRecorder` to `features.skillAuthoring` in config.json, in place. */
export function migrateLegacyFeatureFlags(dataDir: string): void {
  const p = join(dataDir, "config.json");
  try {
    if (!existsSync(p)) return;
    const disk = jsonObjectSchema.safeParse(parseJson(readFileSync(p, "utf8")));
    if (!disk.success) return;
    const features = jsonObjectSchema.safeParse(disk.data.features);
    if (!features.success || !Object.hasOwn(features.data, "skillRecorder")) return;
    const next: JsonObject = { ...features.data };
    if (!Object.hasOwn(next, "skillAuthoring")) next.skillAuthoring = next.skillRecorder === true;
    delete next.skillRecorder;
    writeFileAtomic(p, JSON.stringify({ ...disk.data, features: next }, null, 2), { mode: 0o600 });
    console.log(`[config] features.skillRecorder renamed to features.skillAuthoring (${String(next.skillAuthoring)})`);
  } catch (error) {
    console.error(`[config] could not rename features.skillRecorder: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const HOME_FEATURES = ["claudeUserMcp", "claudeUserSkills"] as const;

export function moveHomeFeatures(dataDir: string): void {
  const p = join(dataDir, "config.json");
  try {
    if (!existsSync(p)) return;
    const disk = jsonObjectSchema.safeParse(parseJson(readFileSync(p, "utf8")));
    if (!disk.success) return;
    const features = jsonObjectSchema.safeParse(disk.data.features);
    if (!features.success || !HOME_FEATURES.some((name) => Object.hasOwn(features.data, name))) return;
    const next: JsonObject = { ...features.data };
    writeAppSettingsFileUnlessPresent(dataDir, { claudeUserMcp: next.claudeUserMcp === true, claudeUserSkills: next.claudeUserSkills === true, claudeUserSetup: false });
    for (const name of HOME_FEATURES) delete next[name];
    writeFileAtomic(p, JSON.stringify({ ...disk.data, features: next }, null, 2), { mode: 0o600 });
  } catch (error) {
    console.error(`[config] could not move the Claude Code switches out of config.json: ${error instanceof Error ? error.message : String(error)}`);
  }
}
