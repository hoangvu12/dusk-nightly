import { z } from "zod";

import type { AppSettings, AppSettingsView } from "../../shared/app-settings.ts";
import type { DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError, linkRoute } from "../device-link/route.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import { appSettingsSchema, forgetAppSettingsFile, readAppSettingsFile, SAFE_APP_SETTINGS, writeAppSettingsFile } from "./app-settings-file.ts";

export const APP_SETTINGS_PATH = "/api/app-settings";
const ASK_MS = 3_000;

const patchSchema = z.object({ claudeUserMcp: z.boolean(), claudeUserSkills: z.boolean(), claudeUserSetup: z.boolean() }).partial().strict();

const readOnHome = linkRoute("app-settings-read", z.object({}), appSettingsSchema);
const writeOnHome = linkRoute("app-settings-write", patchSchema, appSettingsSchema);
const handOver = linkRoute("app-settings-hand-over", z.object({}), appSettingsSchema);

export interface AppSettingsReader {
  read(): Promise<AppSettingsView>;
  lastRead(): AppSettings;
}

export function startAppSettings(deps: { dataDir: string; link: DeviceLink; home(): string | null }): AppSettingsReader & {
  takeOver(previousHome: string): Promise<void>;
  routes: RouteHandler;
} {
  const { dataDir, link } = deps;
  const owner = () => deps.home() ?? link.id;
  const ownedHere = () => owner() === link.id;
  const keep = (patch: z.output<typeof patchSchema>) => writeAppSettingsFile(dataDir, { ...readAppSettingsFile(dataDir), ...patch });
  let last = SAFE_APP_SETTINGS;

  async function read(): Promise<AppSettingsView> {
    if (!ownedHere()) forgetAppSettingsFile(dataDir);
    try {
      last = ownedHere() ? readAppSettingsFile(dataDir) : await link.call(owner(), readOnHome, {}, { timeoutMs: ASK_MS });
      return { settings: last, available: true };
    } catch {
      last = SAFE_APP_SETTINGS;
      return { settings: last, available: false };
    }
  }

  async function change(patch: z.output<typeof patchSchema>): Promise<AppSettings> {
    last = ownedHere() ? keep(patch) : await link.call(owner(), writeOnHome, patch, { timeoutMs: ASK_MS });
    return last;
  }

  const onlyOnHome = () => {
    if (!ownedHere()) throw new DeviceLinkError(409, "This device is not Home.");
  };
  link.handle(readOnHome, async () => {
    onlyOnHome();
    return readAppSettingsFile(dataDir);
  });
  link.handle(writeOnHome, async (patch) => {
    onlyOnHome();
    return keep(patch);
  });
  link.handle(handOver, async () => readAppSettingsFile(dataDir));

  return {
    read,
    lastRead: () => last,
    async takeOver(previousHome) {
      try {
        writeAppSettingsFile(dataDir, await link.call(previousHome, handOver, {}, { timeoutMs: 15_000 }));
      } catch (error) {
        console.warn(`home: could not take the app settings from the previous Home: ${(error as Error).message}`);
      }
    },
    routes: async ({ req, res, path, method, json, readBody }) => {
      if (path !== APP_SETTINGS_PATH) return PASS;
      if (method === "GET") return json(res, 200, await read());
      if (method !== "PATCH") return json(res, 405, { error: "method not allowed" });
      const patch = patchSchema.safeParse(await readBody(req, 4_096));
      if (!patch.success) return json(res, 400, { error: "send claudeUserMcp, claudeUserSkills or claudeUserSetup as true or false" });
      try {
        return json(res, 200, { settings: await change(patch.data), available: true } satisfies AppSettingsView);
      } catch {
        last = SAFE_APP_SETTINGS;
        return json(res, 503, { error: "Home is unavailable, so this can't change until it's back." });
      }
    },
  };
}
