import { type AppConfig, loadConfig, saveConfig, syncCredentialEnv } from "../config.ts";
import { SavedSecretsUnavailable, type SavedSecretStore } from "../saved-secrets.ts";
import { SYNC_MS } from "./home.ts";

const LABEL = "Composio key";
const OWNER = "composio";

export function shareComposioKey(deps: { vault: Pick<SavedSecretStore, "adopt" | "find" | "remove">; cfg: AppConfig }): void {
  const shared = (): string | null | undefined => {
    try {
      return deps.vault.find(LABEL, OWNER)?.value ?? null;
    } catch (error) {
      if (error instanceof SavedSecretsUnavailable) return undefined;
      throw error;
    }
  };
  const use = (key: string) => {
    syncCredentialEnv({ composio: { apiKey: key } });
    if (!key) saveConfig({ composio: { apiKey: "", sessionId: "" } });
    Object.assign(deps.cfg, loadConfig());
  };
  let followed: string | null | undefined;

  const tick = () => {
    const there = shared();
    if (there === undefined) return;
    const own = deps.cfg.composio?.apiKey?.trim() || null;
    if (followed === undefined) followed = there === null ? null : own;
    if (own !== followed) {
      if (own) deps.vault.adopt({ label: LABEL, bots: [OWNER], value: own });
      else if (there !== null) deps.vault.remove(deps.vault.find(LABEL, OWNER)!.id);
      followed = own;
    } else if (there !== followed) {
      use(there ?? "");
      followed = there;
    }
  };
  const timer = setInterval(() => {
    try {
      tick();
    } catch (error) {
      console.warn(`home: could not share the Composio key: ${(error as Error).message}`);
    }
  }, SYNC_MS);
  timer.unref();
}
