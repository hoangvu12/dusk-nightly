import { type AppConfig, loadConfig, saveConfig, syncCredentialEnv } from "../config.ts";
import { SavedSecretsUnavailable } from "../saved-secrets.ts";
import type { VaultOps } from "../vault-ops.ts";
import { SYNC_MS } from "./home.ts";
import { HomeOffline, type Vault } from "./vault.ts";

const LABEL = "Composio key";
const OWNER = "composio";

export function shareComposioKey(deps: { vault: Pick<Vault<VaultOps>, "secretAdopt" | "secretFind" | "secretRemove">; cfg: AppConfig }): void {
  const use = (key: string) => {
    syncCredentialEnv({ composio: { apiKey: key } });
    if (!key) saveConfig({ composio: { apiKey: "", sessionId: "" } });
    Object.assign(deps.cfg, loadConfig());
  };
  let followed: string | null | undefined;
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
      followed = there;
      return;
    }
    homeOffline = false;
    const own = deps.cfg.composio?.apiKey?.trim() || null;
    if (followed === undefined) followed = there === null ? null : own;
    if (own !== followed) {
      if (own) await deps.vault.secretAdopt({ label: LABEL, bots: [OWNER], value: own });
      else if (there !== null) {
        const saved = await deps.vault.secretFind(LABEL, OWNER);
        if (saved) await deps.vault.secretRemove(saved.id);
      }
      followed = own;
    } else if (there !== followed) {
      use(there ?? "");
      followed = there;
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
