import { z } from "zod";

import { loginLabel } from "../../shared/logins.ts";
import type { BotLogins } from "../bot-logins.ts";
import { HomeOffline, type Vault } from "../home/vault.ts";
import { secretForms } from "../login-store.ts";
import { scrubHeldSecrets } from "../redact.ts";
import { mapStrings, SecretPlaceholders, type PlaceholderOwner, type Resolved, type VaultSecret } from "../secret-placeholders.ts";
import { SECRET_RUN_COMMAND } from "../secret-run-command.ts";
import type { VaultOps } from "../vault-ops.ts";
import { sameSecretName } from "./pasted-secret.ts";

type Answer = { status: number; body: Record<string, unknown> };

const useSchema = z.object({ name: z.string().trim().min(1).max(200), field: z.enum(["username", "password"]).optional() });
const runSchema = z.object({
  argv: z.array(z.string().max(32_768)).min(1).max(256),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/), z.string().max(32_768)).refine((env) => Object.keys(env).length <= 64),
});

export function createVaultPlaceholders(deps: {
  vault: Pick<Vault<VaultOps>, "secretLabels" | "secretFind" | "secretUsed">;
  logins: Pick<BotLogins, "sitesFor" | "candidates">;
  maskEverywhere(value: string): void;
  postUsedLines(owner: PlaceholderOwner, names: string[]): void;
}) {
  const placeholders = new SecretPlaceholders(async ({ botId }, secret) => {
    if (secret.kind === "secret") {
      const found = await deps.vault.secretFind(secret.label, botId);
      if (found) void deps.vault.secretUsed(found.id).catch(() => {});
      return found?.value ?? null;
    }
    const login = (await deps.logins.candidates(botId, secret.host)).find((one) => one.username === secret.username);
    if (!login) return null;
    if (secret.field === "username") return login.username;
    return (await login.secrets()).password;
  });

  async function swap<T>(owner: PlaceholderOwner, input: T, allowed?: (path: readonly string[]) => boolean): Promise<Resolved<T>> {
    const resolved = await placeholders.resolve(input, owner, allowed);
    if (resolved.ok && resolved.used.length) {
      for (const one of resolved.used) if (one.hidden) deps.maskEverywhere(one.value);
      deps.postUsedLines(owner, [...new Set(resolved.used.map((one) => one.name))]);
    }
    return resolved;
  }

  async function find(botId: string, wanted: string, field: "username" | "password" | undefined): Promise<{ secret: VaultSecret; name: string } | { error: string }> {
    const labels = await deps.vault.secretLabels(botId);
    const label = labels.find((one) => one.toLowerCase() === wanted.toLowerCase()) ?? labels.find((one) => sameSecretName(one, wanted));
    if (label) return { secret: { kind: "secret", label }, name: label };
    const sites = await deps.logins.sitesFor(botId);
    const named = (login: (typeof sites)[number]) => [loginLabel(login), login.site, ...login.hosts].flatMap((one) => [one, `${one} login`]).map((one) => one.toLowerCase());
    const matches = sites.filter((login) => named(login).includes(wanted.toLowerCase()));
    if (matches.length > 1) return { error: `Several saved logins match ${wanted}: ${matches.map(loginLabel).join(", ")}. Call use_secret again with one of those names.` };
    const login = matches[0];
    if (!login) {
      const saved = [...labels, ...sites.map(loginLabel)];
      return { error: `Nothing named ${wanted} is saved in the Vault for you${saved.length ? `; saved: ${saved.join(", ")}` : ""}. Ask for it with request_credential.` };
    }
    if (!field) return { error: `${loginLabel(login)} is a login: call use_secret again with field username or password.` };
    return { secret: { kind: "login", host: login.hosts[0] ?? login.site, username: login.username, field }, name: `${login.site} login` };
  }

  async function use(owner: PlaceholderOwner, raw: unknown): Promise<Answer> {
    const parsed = useSchema.safeParse(raw);
    if (!parsed.success) return { status: 400, body: { error: "use_secret needs name: a saved secret's or login's name, and field for a login." } };
    let found: Awaited<ReturnType<typeof find>>;
    try {
      found = await find(owner.botId, parsed.data.name, parsed.data.field);
    } catch (error) {
      if (error instanceof HomeOffline) return { status: 503, body: { error: error.message } };
      throw error;
    }
    if ("error" in found) return { status: 404, body: { error: found.error } };
    const placeholder = placeholders.issue(owner, found.secret, found.name);
    return { status: 200, body: { placeholder, text: useText(placeholder, found.name) } };
  }

  async function run(owner: PlaceholderOwner, raw: unknown): Promise<Answer> {
    const parsed = runSchema.safeParse(raw);
    if (!parsed.success) return { status: 400, body: { error: "dusk-secret sent a command dusk can't read." } };
    const resolved = await swap(owner, parsed.data);
    if (!resolved.ok) return { status: 400, body: { error: resolved.error } };
    const mask = resolved.used.filter((one) => one.hidden).flatMap((one) => secretForms(one.value));
    return { status: 200, body: { argv: resolved.value.argv, env: resolved.value.env, mask } };
  }

  async function swappedOrRefused<T>(owner: PlaceholderOwner, input: T, allowed: (path: readonly string[]) => boolean): Promise<T> {
    const resolved = await swap(owner, input, allowed);
    if (!resolved.ok) throw Object.assign(new Error(resolved.error), { status: 400 });
    return resolved.value;
  }

  return { use, run, swappedOrRefused };
}

export const TOOL_ARGUMENTS = (path: readonly string[]): boolean => path[0] === "params" && path[1] === "arguments";

export const maskHeld = <T>(value: T): T => mapStrings(value, scrubHeldSecrets) as T;

function useText(placeholder: string, name: string): string {
  return `${placeholder} stands for ${name}, for you in this conversation, for an hour. Put it where the value goes: in a command run as ${SECRET_RUN_COMMAND} <command> (in its arguments or environment, e.g. TOKEN=${placeholder} ${SECRET_RUN_COMMAND} <command>), in text you type on a computer or in the browser, or in an mcp_server field. dusk swaps in the value as it runs and shows it as •••••• in output; you never see it. Never put it in a command without ${SECRET_RUN_COMMAND}.`;
}
