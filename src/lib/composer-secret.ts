import { credentialResumeOutcome } from "../../shared/credential-request";
import { credentialName, firstCredential } from "../../shared/redact";
import { VAULT_SECRET_TARGET } from "../../shared/saved-secrets";
import { VAULT_REF_ADDRESS, vaultRef } from "../../shared/vault-ref";
import { sendSealed } from "@/lib/sealed-send";
import { api } from "@/state/api";
import type { Message } from "@/state/store";

export type KeyInSend = { key: string; cardId: string | null };

/** The newest Secrets card in the chat that still takes a value. */
export function openSecretCard(messages: readonly Message[] | undefined): Message | null {
  if (!messages) return null;
  for (let index = messages.length - 1; index >= 0; index--) {
    const secret = messages[index]?.secret;
    if (!secret) continue;
    if (credentialResumeOutcome(secret) === null && !secret.superseded && !secret.stopped) return messages[index]!;
  }
  return null;
}

export function keyIn(text: string, sendsAsIs: ReadonlySet<string> = new Set()): string | null {
  let rest = text;
  for (let key = firstCredential(rest); key; key = firstCredential(rest)) {
    if (!sendsAsIs.has(key)) return key;
    rest = rest.replace(key, "");
  }
  return null;
}

/** The credential in words about to be sent, with the open Secrets card it belongs in; null when there is none. */
export function keyInSend(text: string, messages: readonly Message[] | undefined, sendsAsIs?: ReadonlySet<string>): KeyInSend | null {
  const key = keyIn(text, sendsAsIs);
  return key ? { key, cardId: openSecretCard(messages)?.id ?? null } : null;
}

/** The words with one credential taken out; any other stays, to be caught by the next send. */
export function withoutKey(text: string, key: string): string {
  return text.replace(key, "").replace(/[ \t]{2,}/g, " ").replace(/[ \t]+$/gm, "").trim();
}

export function maskKey(key: string): string {
  if (key.startsWith("-----BEGIN")) return `${key.split("\n", 1)[0]} ••••`;
  return `${key.slice(0, Math.min(8, Math.floor(key.length / 4)))}••••${key.slice(-4)}`;
}

export function suggestedName(key: string, text: string): string {
  const base = credentialName(key);
  const taken = (name: string) => text.includes(`${VAULT_REF_ADDRESS}${encodeURIComponent(name)})`);
  let name = base;
  for (let n = 2; taken(name); n++) name = `${base}_${n}`;
  return name;
}

export const withVaultRef = (text: string, key: string, name: string): string => text.replace(key, vaultRef(name));

export function storeInVault(name: string, value: string, bots: readonly string[]): Promise<unknown> {
  return sendSealed("vault.secret", VAULT_SECRET_TARGET(name), { value }, (sealed) =>
    api("/api/saved-secrets", { method: "POST", body: JSON.stringify({ label: name, bots, sealed }) }));
}

const offered = new Map<string, string>();
const watchers = new Set<() => void>();

/** Hands a value to the Secrets card `cardId`, which takes it into its private field. */
export function offerToSecretCard(cardId: string, value: string): void {
  offered.set(cardId, value);
  for (const watch of Array.from(watchers)) watch();
}

/** The value offered to `cardId`, once. */
export function takeOfferedSecret(cardId: string): string | undefined {
  const value = offered.get(cardId);
  offered.delete(cardId);
  return value;
}

export function watchOfferedSecrets(watch: () => void): () => void {
  watchers.add(watch);
  return () => { watchers.delete(watch); };
}
