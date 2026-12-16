import { randomUUID } from "node:crypto";

import { loginMatchesHost, loginPageCheck, loginPlace, loginSite, type LoginPlace } from "../shared/logins.ts";
import type { Vault } from "./home/vault.ts";
import type { FillCandidate } from "./login-fill.ts";
import type { SecretVerdict } from "./secret-failure.ts";
import type { TotpKey } from "./totp.ts";
import type { LoginRouteDeps } from "./routes/logins.ts";
import type { VaultOps } from "./vault-ops.ts";

/** What the bot's browser shows while the person answers a sign-in card. */
export interface ObservedPage {
  host: string;
  /** It has a password box, shown or not yet, or a username or email box: a sign-in page, or its first step. */
  signIn: boolean;
}

const OBSERVE_PAGE = `JSON.stringify({ href: location.href, signIn: Boolean(document.querySelector('input[type="password"], input[type="email"], input[autocomplete~="username"], input[autocomplete~="email"]')) })`;

/** Null when nothing a login could be filled on is open. */
export async function observeSignInPage(engine: (args: string[]) => Promise<Record<string, unknown> | null>): Promise<ObservedPage | null> {
  let value: unknown;
  try { value = (await engine(["eval", OBSERVE_PAGE]))?.result; } catch { return null; }
  for (let depth = 0; depth < 2 && typeof value === "string"; depth++) {
    try { value = JSON.parse(value); } catch { return null; }
  }
  const page = value as { href?: unknown; signIn?: unknown } | null;
  if (typeof page?.href !== "string") return null;
  const check = loginPageCheck(page.href);
  return check.ok ? { host: check.pageHost, signIn: page.signIn === true } : null;
}

/** A sign-in page on another site than the card's, which a login saved from the card fills only once the person, shown
 * that host on the card, confirms it: a page the bot chose must not receive a password saved for the site the card names. */
export function cardSignInElsewhere(cardHost: string, observed: ObservedPage | null): string | null {
  return observed?.signIn && loginSite(observed.host) !== loginSite(cardHost) ? observed.host : null;
}

/** Where a login saved from a sign-in card fills: the card's site, the sign-in page open on that site (else the card's
 * own host), and a sign-in page on another site when the person confirmed it. */
export function cardLoginPlace(cardHost: string, observed: ObservedPage | null, confirmedHost: unknown): LoginPlace {
  const onSite = observed?.signIn && loginSite(observed.host) === loginSite(cardHost) ? observed.host : cardHost;
  const elsewhere = cardSignInElsewhere(cardHost, observed);
  return loginPlace(cardHost, [onSite, ...(elsewhere && confirmedHost === elsewhere ? [elsewhere] : [])]);
}

/** How long a login the person gave for one task only stays usable when no fill used it. */
export const ONCE_LOGIN_MS = 60 * 60_000;

type OnceLogin = LoginPlace & { id: string; botId: string; username: string; password: string; totp: TotpKey | null; until: number };

export type LoginVault = Pick<Vault<VaultOps>, "loginList" | "loginCreate" | "loginUpdate" | "loginRemove" | "loginSites" | "loginCandidates" | "loginSecrets"
  | "loginUsed" | "loginRejected" | "onePasswordStatus" | "onePasswordList" | "onePasswordConnect" | "onePasswordRefresh" | "onePasswordDisconnect" | "onePasswordGrant">;

export class BotLogins {
  readonly vault: LoginVault;
  // never written anywhere: gone once a fill used it, after an hour, or when the server stops
  private readonly once = new Map<string, OnceLogin>();
  private readonly now: () => number;

  constructor(vault: LoginVault, now: () => number = Date.now) {
    this.vault = vault;
    this.now = now;
  }

  /** A login the person typed into a login card with Save to Vault off: usable by this bot until a fill succeeds with it. */
  keepOnce(botId: string, host: string, login: { username: string; password: string; totp: TotpKey | null }): string {
    const id = `once-${randomUUID()}`;
    this.once.set(id, { ...loginPlace(host), id, botId, ...login, until: this.now() + ONCE_LOGIN_MS });
    return id;
  }

  private onceFor(botId: string): OnceLogin[] {
    const at = this.now();
    for (const [id, login] of this.once) if (login.until <= at) this.once.delete(id);
    return [...this.once.values()].filter((login) => login.botId === botId);
  }

  /** Where a login card's answer goes: the Vault for this bot, or, with Save off or `vault` false (a Team Cloud's member
   * never adds to the shared Vault from a card), memory for this task only. */
  cardLogins(options: { vault: boolean }) {
    return {
      has: (botId: string, host: string) => this.has(botId, host),
      keep: async (login: { botId: string; host: string; username: string; password: string; totp: TotpKey | null; remember: boolean }) => {
        const { botId, host, username, password, totp, remember } = login;
        if (remember && options.vault) await this.vault.loginCreate({ ...loginPlace(host), username, password, totp, source: "card", bots: [botId] });
        else this.keepOnce(botId, host, { username, password, totp });
      },
    };
  }

  /** A login this bot may use fills on this host already. */
  async has(botId: string, host: string): Promise<boolean> {
    return this.onceFor(botId).some((login) => loginMatchesHost(login, host)) || (await this.vault.loginCandidates(botId, host)).length > 0;
  }

  /** Where each login the bot may use fills, with its username. */
  async sitesFor(botId: string): Promise<Array<LoginPlace & { username: string }>> {
    const once = this.onceFor(botId).map(({ site, hosts, exactHost, username }) => ({ site, hosts: [...hosts], exactHost, username }));
    return [...await this.vault.loginSites(botId), ...once];
  }

  /** Secrets are read only when one is filled. */
  async candidates(botId: string, pageHost: string): Promise<FillCandidate[]> {
    return [
      ...(await this.vault.loginCandidates(botId, pageHost)).map((login): FillCandidate => ({
        ...login, secrets: () => this.vault.loginSecrets(botId, pageHost, login.id),
      })),
      ...this.onceFor(botId).filter((login) => loginMatchesHost(login, pageHost)).map((login): FillCandidate => ({
        id: login.id, site: login.site, hosts: login.hosts, exactHost: login.exactHost, username: login.username, source: "card",
        secrets: async () => ({ password: login.password, totp: login.totp }),
      })),
    ];
  }

  /** A fill the site refused. invalid: a saved login is deleted, or only its 2FA key when a code was refused, and a
   * task-only one is forgotten; check: a saved one is marked for the person to look at. A 1Password login is never
   * changed here. Null when nothing changed. */
  async rejected(id: string, step: "login" | "code", verdict: SecretVerdict): Promise<{ site: string; host: string; change: "removed" | "removedTotp" | "flagged" | "forgotten" } | null> {
    if (verdict === "transient") return null;
    const once = this.once.get(id);
    if (!once) return this.vault.loginRejected(id, step, verdict);
    if (verdict !== "invalid") return null;
    this.once.delete(id);
    return { site: once.site, host: once.hosts[0] ?? once.site, change: "forgotten" };
  }

  async markUsed(id: string): Promise<void> {
    if (!this.once.delete(id)) await this.vault.loginUsed(id);
  }

  async credentialConfig<T extends object>(config: T): Promise<T & { onePassword: { connected: boolean } }> {
    return { ...config, onePassword: { connected: (await this.vault.onePasswordStatus()).connected } };
  }

  routes(botExists: (id: string) => boolean): LoginRouteDeps {
    return {
      list: () => this.vault.loginList(),
      create: (input) => this.vault.loginCreate(input),
      update: (id, patch) => this.vault.loginUpdate(id, patch),
      remove: (id) => this.vault.loginRemove(id),
      botExists,
      onePassword: {
        status: () => this.vault.onePasswordStatus(),
        list: () => this.vault.onePasswordList(),
        connect: (token) => this.vault.onePasswordConnect(token),
        refresh: () => this.vault.onePasswordRefresh(),
        disconnect: () => this.vault.onePasswordDisconnect(),
        grant: (vaultId, bots) => this.vault.onePasswordGrant(vaultId, bots),
      },
    };
  }
}
