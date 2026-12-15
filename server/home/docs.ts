import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import type { ConnectorSync } from "../connector-sync.ts";
import { LOGINS_FILE, type LoginStore } from "../login-store.ts";
import { SAVED_SECRETS_FILE, type SavedSecretStore } from "../saved-secrets.ts";
import { ensureSections } from "../section-context.ts";
import type { SettingsSync } from "../settings-sync.ts";
import type { Store } from "../store.ts";

export interface SharedDoc {
  name: string;
  /** Security: for a vault store a digest of the sealed file, so no secret is ever hashed. */
  stamp(): string;
  read(): unknown;
  write(value: unknown): void;
  merge(home: unknown, joining: unknown): unknown;
}

export const SIDEBAR_PREFS = ["duskbot.sidebarSectionOrder.v1", "duskbot.sidebarSectionOrder.simple.v1"] as const;

const digest = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const fileStamp = (file: string) => (existsSync(file) ? digest(readFileSync(file)) : "");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function union<T>(home: T[], joining: T[], key: (record: T) => string, newer: (a: T, b: T) => boolean): T[] {
  const kept = new Map(home.map((record) => [key(record), record]));
  for (const record of joining) {
    const there = kept.get(key(record));
    if (!there || newer(record, there)) kept.set(key(record), record);
  }
  return [...kept.values()];
}

const dated = z.object({ updatedAt: z.number() }).passthrough();
const vaultFile = z.object({ version: z.literal(1), secrets: z.array(dated.extend({ label: z.string() })) }).passthrough();
const loginsFile = z.object({
  version: z.literal(1), logins: z.array(dated.extend({ id: z.string() })),
  onePassword: z.unknown().optional(), onePasswordGrants: z.record(z.string(), z.unknown()).optional(),
}).passthrough();
const later = (a: { updatedAt: number }, b: { updatedAt: number }) => a.updatedAt > b.updatedAt;

export interface SharedDocsDeps {
  dataDir: string;
  savedSecrets: Pick<SavedSecretStore, "exportAll" | "importAll">;
  logins: Pick<LoginStore, "exportAll" | "importAll">;
  store: Pick<Store, "sections" | "changeEmptySection">;
  connectors: Pick<ConnectorSync, "list" | "definition" | "put" | "remove">;
  settings: Pick<SettingsSync, "ui" | "setUi">;
  now?(): number;
}

export function sharedDocs(deps: SharedDocsDeps): SharedDoc[] {
  const now = deps.now ?? Date.now;
  const plain = (doc: Omit<SharedDoc, "stamp">): SharedDoc => ({ ...doc, stamp: () => digest(JSON.stringify(doc.read())) });

  const vault: SharedDoc = {
    name: "vault",
    stamp: () => fileStamp(join(deps.dataDir, SAVED_SECRETS_FILE)),
    read: () => deps.savedSecrets.exportAll(),
    write: (value) => deps.savedSecrets.importAll(value),
    merge(home, joining) {
      const [ours, theirs] = [vaultFile.parse(home), vaultFile.parse(joining)];
      return { ...ours, secrets: union(ours.secrets, theirs.secrets, (secret) => secret.label.trim().toLowerCase(), later) };
    },
  };

  const logins: SharedDoc = {
    name: "logins",
    stamp: () => fileStamp(join(deps.dataDir, LOGINS_FILE)),
    read: () => deps.logins.exportAll(),
    write: (value) => deps.logins.importAll(value),
    merge(home, joining) {
      const [ours, theirs] = [loginsFile.parse(home), loginsFile.parse(joining)];
      return { ...theirs, ...ours, logins: union(ours.logins, theirs.logins, (login) => login.id, later),
        onePassword: ours.onePassword ?? theirs.onePassword, onePasswordGrants: { ...theirs.onePasswordGrants, ...ours.onePasswordGrants } };
    },
  };

  const names = z.array(z.string().trim().min(1).max(60));
  const sections = plain({
    name: "sections",
    read: () => deps.store.sections,
    write(value) {
      const wanted = names.parse(value);
      for (const name of deps.store.sections) if (!wanted.includes(name)) deps.store.changeEmptySection(name, null);
      ensureSections(wanted);
    },
    merge: (home, joining) => [...new Set([...names.parse(home), ...names.parse(joining)])],
  });

  const servers = z.record(z.string(), z.record(z.string(), z.unknown()));
  const connectors = plain({
    name: "connectors",
    read() {
      const out: Record<string, unknown> = {};
      for (const { name } of deps.connectors.list().servers) {
        const found = deps.connectors.definition(name);
        if (found.ok) out[name] = found.body.server;
      }
      return out;
    },
    write(value) {
      const wanted = servers.parse(value);
      const here = connectors.read() as Record<string, unknown>;
      for (const [name, server] of Object.entries(wanted)) if (!same(here[name], server)) deps.connectors.put(name, server, now());
      for (const name of Object.keys(here)) if (!(name in wanted)) deps.connectors.remove(name, now());
    },
    merge: (home, joining) => ({ ...servers.parse(joining), ...servers.parse(home) }),
  });

  const prefs = z.object(Object.fromEntries(SIDEBAR_PREFS.map((name) => [name, z.string().nullable()])));
  const sidebar = plain({
    name: "sidebar",
    read() {
      const ui = deps.settings.ui();
      return Object.fromEntries(SIDEBAR_PREFS.map((name) => [name, ui[name]?.value ?? null]));
    },
    write(value) {
      const wanted = prefs.parse(value);
      const here = sidebar.read() as Record<string, string | null>;
      for (const name of SIDEBAR_PREFS) if (wanted[name] !== here[name]) deps.settings.setUi(name, wanted[name] ?? null, now());
    },
    merge(home, joining) {
      const [ours, theirs] = [prefs.parse(home), prefs.parse(joining)];
      return Object.fromEntries(SIDEBAR_PREFS.map((name) => [name, ours[name] ?? theirs[name] ?? null]));
    },
  });

  return [vault, logins, sections, connectors, sidebar];
}
