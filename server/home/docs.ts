import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { reorderStable } from "../../shared/bot-order.ts";
import type { TokenApps } from "../app-tokens/service.ts";
import { writeFileAtomicIfChanged } from "../atomic.ts";
import type { TokenAccount } from "../app-tokens/store.ts";
import type { ConnectorSync } from "../connector-sync.ts";
import { LOGINS_FILE, type LoginStore } from "../login-store.ts";
import { SAVED_SECRETS_FILE, type SavedSecretStore } from "../saved-secrets.ts";
import { ensureSections } from "../section-context.ts";
import type { SettingsSync } from "../settings-sync.ts";
import type { Store } from "../store.ts";

export type AgreedVersions = Record<string, string>;

export interface SharedDoc {
  name: string;
  /** Security: for a vault store a digest of the sealed file, so no secret is ever hashed. */
  stamp(): string;
  read(): unknown;
  write(value: unknown): void;
  merge(home: unknown, theirs: unknown, seen?: AgreedVersions): unknown;
  seen?(value: unknown): AgreedVersions;
}

export const SIDEBAR_PREFS = ["duskbot.sidebarSectionOrder.v1", "duskbot.sidebarSectionOrder.simple.v1"] as const;

const digest = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const fileStamp = (file: string) => (existsSync(file) ? digest(readFileSync(file)) : "");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type Entries<T> = Array<[string, T]>;
interface Versions<T> { version(record: T): string; at?(record: T): number }

const seenOf = <T>(entries: Entries<T>, versions: Versions<T>): AgreedVersions =>
  Object.fromEntries(entries.map(([key, record]) => [digest(key), digest(versions.version(record))]));

function mergeEntries<T>(home: Entries<T>, theirs: Entries<T>, seen: AgreedVersions | undefined, versions: Versions<T>): Entries<T> {
  const mark = (record: T) => digest(versions.version(record));
  const kept = new Map(home.map(([key, record]) => [digest(key), [key, record] as [string, T]]));
  for (const [key, record] of theirs) {
    const id = digest(key);
    const there = kept.get(id)?.[1];
    if (seen?.[id] === mark(record)) continue;
    if (there === undefined || seen?.[id] === mark(there) || (versions.at ? versions.at(record) > versions.at(there) : seen !== undefined)) kept.set(id, [key, record]);
  }
  const theirIds = new Set(theirs.map(([key]) => digest(key)));
  for (const [id, version] of Object.entries(seen ?? {})) {
    const there = kept.get(id)?.[1];
    if (!theirIds.has(id) && there !== undefined && mark(there) === version) kept.delete(id);
  }
  return [...kept.values()];
}

const dated = z.object({ updatedAt: z.number() }).passthrough();
const vaultFile = z.object({ version: z.literal(1), secrets: z.array(dated.extend({ label: z.string() })) }).passthrough();
const loginsFile = z.object({
  version: z.literal(1), logins: z.array(dated.extend({ id: z.string() })),
  onePassword: z.object({ connectedAt: z.number() }).passthrough().optional(), onePasswordGrants: z.record(z.string(), z.unknown()).optional(),
}).passthrough();
const byUpdate: Versions<{ updatedAt: number }> = { version: (record) => String(record.updatedAt), at: (record) => record.updatedAt };
const byConnect: Versions<{ connectedAt: number }> = { version: (record) => String(record.connectedAt), at: (record) => record.connectedAt };
const byValue: Versions<unknown> = { version: (record) => JSON.stringify(record) };

function keyed<V, T>(parse: (value: unknown) => V, entries: (value: V) => Entries<T>, build: (home: V, kept: Entries<T>) => unknown, versions: Versions<T>) {
  return {
    merge(home: unknown, theirs: unknown, seen?: AgreedVersions) {
      const ours = parse(home);
      return build(ours, mergeEntries(entries(ours), entries(parse(theirs)), seen, versions));
    },
    seen: (value: unknown) => seenOf(entries(parse(value)), versions),
  };
}

const secretEntries =(file: z.infer<typeof vaultFile>) => file.secrets.map((secret) => [secret.label.trim().toLowerCase(), secret] as [string, typeof secret]);
const loginParts = (file: z.infer<typeof loginsFile>) => ({
  logins: file.logins.map((login) => [login.id, login] as [string, typeof login]),
  onePassword: file.onePassword ? [["1password", file.onePassword] as [string, typeof file.onePassword]] : [],
  grants: Object.entries(file.onePasswordGrants ?? {}).map(([vault, bots]) => [`grant:${vault}`, bots] as [string, unknown]),
});

export interface SharedDocsDeps {
  dataDir: string;
  savedSecrets: Pick<SavedSecretStore, "exportAll" | "importAll">;
  logins: Pick<LoginStore, "exportAll" | "importAll">;
  store: Pick<Store, "sections" | "changeEmptySection">;
  connectors: Pick<ConnectorSync, "list" | "definition" | "put" | "remove">;
  settings: Pick<SettingsSync, "ui" | "setUi">;
  tokenApps: Pick<TokenApps, "store" | "keep" | "remove">;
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
    ...keyed(vaultFile.parse, secretEntries, (ours, kept) => ({ ...ours, secrets: kept.map(([, secret]) => secret) }), byUpdate),
  };

  const logins: SharedDoc = {
    name: "logins",
    stamp: () => fileStamp(join(deps.dataDir, LOGINS_FILE)),
    read: () => deps.logins.exportAll(),
    write: (value) => deps.logins.importAll(value),
    merge(home, theirs, seen) {
      const file = loginsFile.parse(home);
      const [ours, mine] = [loginParts(file), loginParts(loginsFile.parse(theirs))];
      const grants = mergeEntries(ours.grants, mine.grants, seen, byValue);
      return { ...file, logins: mergeEntries(ours.logins, mine.logins, seen, byUpdate).map(([, login]) => login),
        onePassword: mergeEntries(ours.onePassword, mine.onePassword, seen, byConnect)[0]?.[1],
        onePasswordGrants: grants.length ? Object.fromEntries(grants.map(([key, bots]) => [key.slice("grant:".length), bots])) : undefined };
    },
    seen(value) {
      const parts = loginParts(loginsFile.parse(value));
      return { ...seenOf(parts.logins, byUpdate), ...seenOf(parts.onePassword, byConnect), ...seenOf(parts.grants, byValue) };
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
    ...keyed(names.parse, (list) => list.map((name) => [name, name] as [string, string]), (_, kept) => kept.map(([name]) => name), byValue),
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
    ...keyed(servers.parse, Object.entries, (_, kept) => Object.fromEntries(kept), byValue),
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
    ...keyed(prefs.parse, (set) => Object.entries(set).filter(([, value]) => value !== null),
      (_, kept) => Object.fromEntries(SIDEBAR_PREFS.map((name) => [name, kept.find(([key]) => key === name)?.[1] ?? null])), byValue),
  });

  const pasted = () => deps.tokenApps.store.list().filter((account) => account.via === "token");
  const tokenAccounts = z.object({ accounts: z.array(z.object({ id: z.string(), connectedAt: z.number() }).passthrough()) });
  const appTokens: SharedDoc = {
    name: "appTokens",
    stamp: () => digest(JSON.stringify(pasted().map(({ id, connectedAt }) => [id, connectedAt]))),
    read: () => ({ accounts: pasted() }),
    write(value) {
      const wanted = tokenAccounts.parse(value).accounts as TokenAccount[];
      const here = pasted();
      for (const account of wanted) if (!here.some((one) => one.id === account.id && one.connectedAt === account.connectedAt)) deps.tokenApps.keep(account);
      for (const account of here) if (!wanted.some((one) => one.id === account.id)) deps.tokenApps.remove(account.id);
    },
    ...keyed(tokenAccounts.parse, (file) => file.accounts.map((account) => [account.id, account] as [string, typeof account]), (_, kept) => ({ accounts: kept.map(([, account]) => account) }), byConnect),
  };

  return [vault, logins, sections, connectors, sidebar, appTokens];
}

const ranksFile = z.record(z.string(), z.object({ rank: z.number(), at: z.number() }));
const byRank: Versions<{ rank: number; at: number }> = { version: (record) => `${record.rank}@${record.at}`, at: (record) => record.at };

export function botOrder(deps: { dataDir: string; changed(): void }) {
  const file = join(deps.dataDir, "bot-order.json");
  let ranks = existsSync(file) ? ranksFile.parse(JSON.parse(readFileSync(file, "utf8"))) : {};
  const save = (next: typeof ranks) => { ranks = next; writeFileAtomicIfChanged(file, `${JSON.stringify(ranks)}\n`); };
  return {
    sort: <T extends { id: string }>(bots: readonly T[]) => reorderStable(bots, bots.map((bot) => bot.id).filter((id) => ranks[id]).sort((a, b) => ranks[a]!.rank - ranks[b]!.rank || a.localeCompare(b))),
    place(botIds: readonly string[]) {
      const at = Date.now();
      save({ ...ranks, ...Object.fromEntries(botIds.flatMap((id, rank) => ranks[id]?.rank === rank ? [] : [[id, { rank, at }]])) });
    },
    doc: {
      name: "botOrder",
      stamp: () => digest(JSON.stringify(ranks)),
      read: () => ranks,
      write(value) {
        if (same(value, ranks)) return;
        save(ranksFile.parse(value));
        deps.changed();
      },
      ...keyed(ranksFile.parse, Object.entries, (_, kept) => Object.fromEntries(kept), byRank),
    } satisfies SharedDoc,
  };
}
