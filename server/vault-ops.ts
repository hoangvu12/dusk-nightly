import type { LoginBots } from "../shared/logins.ts";
import type { FillCandidate } from "./login-fill.ts";
import type { LoginPatch, LoginStore, NewLogin } from "./login-store.ts";
import type { OnePasswordLogins } from "./onepassword.ts";
import type { SavedSecretStore } from "./saved-secrets.ts";
import type { SecretVerdict } from "./secret-failure.ts";

export type LoginChange = { site: string; host: string; change: "removed" | "removedTotp" | "flagged" };

export function vaultOps(deps: { logins: LoginStore; onePassword: OnePasswordLogins; secrets: SavedSecretStore }) {
  const { logins, onePassword, secrets } = deps;

  async function candidates(botId: string, host: string): Promise<FillCandidate[]> {
    await onePassword.fresh();
    return [
      ...logins.usableFor(host, botId).map((login): FillCandidate => ({
        id: login.id, site: login.site, hosts: login.hosts, exactHost: login.exactHost, username: login.username, source: login.source,
        secrets: async () => ({ password: login.password, totp: login.totp ?? null }),
      })),
      ...onePassword.candidates(host, botId),
    ];
  }

  return {
    loginList: () => logins.list(),
    loginCreate: (input: NewLogin) => logins.create(input),
    loginUpdate: (id: string, patch: LoginPatch) => logins.update(id, patch),
    loginRemove: (id: string) => logins.remove(id),
    loginSites: (botId: string) => [...logins.sitesFor(botId), ...onePassword.sitesFor(botId)],
    loginCandidates: async (botId: string, host: string) => (await candidates(botId, host)).map(({ secrets: _secrets, ...login }) => login),
    async loginSecrets(botId: string, host: string, id: string) {
      const found = (await candidates(botId, host)).find((login) => login.id === id);
      if (!found) throw new Error("This login is no longer saved for this site.");
      return found.secrets();
    },
    loginUsed(id: string) {
      logins.markUsed(id);
      onePassword.markUsed(id);
    },
    loginRejected(id: string, step: "login" | "code", verdict: SecretVerdict): LoginChange | null {
      const saved = logins.get(id);
      if (!saved || verdict === "transient") return null;
      const where = { site: saved.site, host: saved.hosts[0] ?? saved.site };
      if (verdict === "check") return logins.flag(id) ? { ...where, change: "flagged" } : null;
      if (step === "code" && saved.totp) {
        logins.update(id, { totp: null });
        return { ...where, change: "removedTotp" };
      }
      return logins.remove(id) ? { ...where, change: "removed" } : null;
    },
    onePasswordStatus: () => onePassword.status(),
    onePasswordList() {
      void onePassword.fresh();
      return onePassword.list();
    },
    async onePasswordConnect(token: string) {
      const status = await onePassword.refresh(token);
      logins.setOnePasswordToken(token);
      return status;
    },
    onePasswordRefresh: () => onePassword.refresh(),
    onePasswordDisconnect() {
      logins.setOnePasswordToken(null);
      onePassword.clear();
      return onePassword.status();
    },
    onePasswordGrant(vaultId: string, bots: LoginBots) {
      if (!onePassword.hasVault(vaultId)) return null;
      logins.setOnePasswordGrant(vaultId, bots);
      return onePassword.status();
    },
    secretList: () => secrets.list(),
    secretLabels: (botId: string) => secrets.labelsFor(botId),
    secretFind: (label: string, botId: string) => secrets.find(label, botId),
    secretSave: (input: { label: string; botId: string; value: string }) => secrets.save(input),
    secretAdopt: (input: { label: string; bots: string[]; value: string }) => secrets.adopt(input),
    secretUsed: (id: string) => secrets.markUsed(id),
    secretFlag: (id: string) => secrets.flag(id),
    secretRemove: (id: string) => secrets.remove(id),
    secretForgetBot: (botId: string) => secrets.forgetBot(botId),
    handOverBot(from: string, to: string) {
      secrets.handOver(from, to);
      logins.handOver(from, to);
    },
  };
}

export type VaultOps = ReturnType<typeof vaultOps>;
