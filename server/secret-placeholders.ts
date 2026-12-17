import { randomBytes } from "node:crypto";

import { HomeOffline } from "./home/vault.ts";

export const PLACEHOLDER_TTL_MS = 60 * 60 * 1000;
export const UNKNOWN_SECRET = "unknown or expired secret";

const SHAPED = /⟦dusk:[^⟧]{0,200}⟧/gu;
const ISSUED = /^⟦dusk:[A-Z0-9_]{1,64}:([0-9a-f]{16})⟧$/u;

export interface PlaceholderOwner {
  botId: string;
  threadId: string;
}

export type VaultSecret =
  | { kind: "secret"; label: string }
  | { kind: "login"; host: string; username: string; field: "username" | "password" };

export interface SecretUse {
  name: string;
  value: string;
  hidden: boolean;
}

export type Resolved<T> = { ok: true; value: T; used: SecretUse[] } | { ok: false; error: string };

type Issued = { owner: PlaceholderOwner; secret: VaultSecret; shownName: string; expiresAt: number };

export const hasPlaceholder = (text: string): boolean => text.includes("⟦dusk:");

export function placeholderName(name: string): string {
  return name.normalize("NFKD").replace(/[^A-Za-z0-9]+/gu, "_").replace(/^_+|_+$/gu, "").toUpperCase().slice(0, 64) || "SECRET";
}

function strings(value: unknown, path: string[], visit: (text: string, path: string[]) => void): void {
  if (typeof value === "string") visit(value, path);
  else if (Array.isArray(value)) value.forEach((item, index) => strings(item, [...path, String(index)], visit));
  else if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) strings(child, [...path, key], visit);
}

export function mapStrings(value: unknown, swap: (text: string) => string): unknown {
  if (typeof value === "string") return swap(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, swap));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, mapStrings(child, swap)]));
  return value;
}

export class SecretPlaceholders {
  private readonly issued = new Map<string, Issued>();
  private readonly read: (owner: PlaceholderOwner, secret: VaultSecret) => Promise<string | null>;
  private readonly now: () => number;

  constructor(read: (owner: PlaceholderOwner, secret: VaultSecret) => Promise<string | null>, now: () => number = Date.now) {
    this.read = read;
    this.now = now;
  }

  issue(owner: PlaceholderOwner, secret: VaultSecret, shownName: string): string {
    this.sweep();
    const code = randomBytes(8).toString("hex");
    this.issued.set(code, { owner: { ...owner }, secret, shownName, expiresAt: this.now() + PLACEHOLDER_TTL_MS });
    return `⟦dusk:${placeholderName(secret.kind === "login" ? `${shownName} ${secret.field}` : shownName)}:${code}⟧`;
  }

  async resolve<T>(input: T, owner: PlaceholderOwner, allowed: (path: readonly string[]) => boolean = () => true): Promise<Resolved<T>> {
    this.sweep();
    const found = new Map<string, Issued>();
    let refusal: string | null = null;
    strings(input, [], (text, path) => {
      for (const [shaped] of text.matchAll(SHAPED)) {
        if (refusal) return;
        const entry = this.issued.get(ISSUED.exec(shaped)?.[1] ?? "");
        if (!entry || entry.owner.botId !== owner.botId || entry.owner.threadId !== owner.threadId) {
          refusal = `${shaped} is an ${UNKNOWN_SECRET}. Get a new placeholder with use_secret in this conversation; nothing was run.`;
        } else if (!allowed(path)) {
          refusal = `A secret placeholder can't go in ${path.join(".") || "this call"}; nothing was run.`;
        } else found.set(shaped, entry);
      }
    });
    if (refusal) return { ok: false, error: refusal };
    if (!found.size) return { ok: true, value: input, used: [] };
    const values = new Map<string, string>();
    const used: SecretUse[] = [];
    try {
      for (const [shaped, entry] of found) {
        const value = await this.read(owner, entry.secret);
        if (value === null) return { ok: false, error: `${entry.shownName} is no longer saved in the Vault for you; nothing was run. Ask for it with request_credential.` };
        values.set(shaped, value);
        used.push({ name: entry.shownName, value, hidden: entry.secret.kind === "secret" || entry.secret.field === "password" });
      }
    } catch (error) {
      if (error instanceof HomeOffline) return { ok: false, error: error.message };
      throw error;
    }
    return { ok: true, value: mapStrings(input, (text) => text.replace(SHAPED, (shaped) => values.get(shaped) ?? shaped)) as T, used };
  }

  private sweep(): void {
    const now = this.now();
    for (const [code, entry] of this.issued) if (entry.expiresAt <= now) this.issued.delete(code);
  }
}
