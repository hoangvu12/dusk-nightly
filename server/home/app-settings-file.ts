import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import type { AppSettings } from "../../shared/app-settings.ts";
import { writeFileAtomicIfChanged } from "../atomic.ts";

export const APP_SETTINGS_FILE = "app-settings.json";
export const appSettingsSchema = z.object({ claudeUserMcp: z.boolean().default(false), claudeUserSkills: z.boolean().default(false) });
export const SAFE_APP_SETTINGS: AppSettings = appSettingsSchema.parse({});

export function readAppSettingsFile(dataDir: string): AppSettings {
  try {
    return appSettingsSchema.parse(JSON.parse(readFileSync(join(dataDir, APP_SETTINGS_FILE), "utf8")));
  } catch {
    return SAFE_APP_SETTINGS;
  }
}

export function writeAppSettingsFile(dataDir: string, settings: AppSettings): AppSettings {
  writeFileAtomicIfChanged(join(dataDir, APP_SETTINGS_FILE), `${JSON.stringify(settings, null, 2)}\n`);
  return settings;
}

export function forgetAppSettingsFile(dataDir: string): void {
  rmSync(join(dataDir, APP_SETTINGS_FILE), { force: true });
}

export function writeAppSettingsFileUnlessPresent(dataDir: string, settings: AppSettings): void {
  if (!existsSync(join(dataDir, APP_SETTINGS_FILE))) writeAppSettingsFile(dataDir, settings);
}
