import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";

import { readSavedStateOrEmpty, writeFileAtomicIfChanged } from "../atomic.ts";
import { type AppConfig, loadConfig, saveConfig, syncCredentialEnv } from "../config.ts";
import { SavedSecretsUnavailable } from "../saved-secrets.ts";
import type { VaultOps } from "../vault-ops.ts";
import { SYNC_MS } from "./home.ts";
import { HomeOffline, type Vault } from "./vault.ts";

const LABEL = "Composio key";
const OWNER = "composio";
const followedSchema = z.object({ digest: z.string().nullable().default(null) });
const digestOf = (key: string | null) => key === null ? null : createHash("sha256").update(key).digest("hex");

export function shareComposioKey(deps: {
  vault: Pick<Vault<VaultOps>, "secretAdopt" | "secretFind" | "secretRemove">;
  cfg: AppConfig;
  dataDir: string;
  forgetHere(): void;
}): void {
  const followedFile = join(deps.dataDir, "composio-key-followed.json");
  const use = (key: string) => {
    syncCredentialEnv({ composio: { apiKey: key } });
    if (!key) {
      saveConfig({ composio: { apiKey: "", sessionId: "" } });
      deps.forgetHere();
    }
    Object.assign(deps.cfg, loadConfig());
  };
  let followed: string | null | undefined;
  const follow = (key: string | null) => {
    followed = key;
    writeFileAtomicIfChanged(followedFile, `${JSON.stringify({ digest: digestOf(key) })}\n`);
  };
  let homeOffline = false;

  const tick = async () => {
    let there: string | null;
    try {
      there = (await deps.vault.secretFind(LABEL, OWNER))?.value ?? null;
    } catch (error) {
      if (error instanceof SavedSecretsUnavailable) return;
      if (!(error instanceof HomeOffline)) throw error;
      homeOffline = true;
      syncCredentialEnv({ composio: { apiKey: "" } });
      deps.cfg.composio = { ...deps.cfg.composio, apiKey: "" };
      return;
    }
    if (homeOffline && followed !== undefined) {
      homeOffline = false;
      use(there ?? "");
      follow(there);
      return;
    }
    homeOffline = false;
    const own = deps.cfg.composio?.apiKey?.trim() || null;
    if (followed === undefined) {
      const clearedOnHome = there === null && own !== null && readSavedStateOrEmpty(followedFile, followedSchema, { digest: null }).digest === digestOf(own);
      follow(there === null && !clearedOnHome ? null : own);
    }
    if (own !== followed) {
      if (own) await deps.vault.secretAdopt({ label: LABEL, bots: [OWNER], value: own });
      else if (there !== null) {
        const saved = await deps.vault.secretFind(LABEL, OWNER);
        if (saved) await deps.vault.secretRemove(saved.id);
      }
      follow(own);
    } else if (there !== followed) {
      use(there ?? "");
      follow(there);
    }
  };
  let ticking = false;
  const timer = setInterval(() => {
    if (ticking) return;
    ticking = true;
    tick()
      .catch((error) => console.warn(`home: could not share the Composio key: ${(error as Error).message}`))
      .finally(() => { ticking = false; });
  }, SYNC_MS);
  timer.unref();
}
