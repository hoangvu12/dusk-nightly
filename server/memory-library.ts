import { randomUUID } from "node:crypto";

import { factIdentity, foldForMatch } from "./memory-entries.ts";
import { memoryStoreDb } from "./message-db.ts";

export const WORLD_KINDS = ["person", "place", "organization"] as const;
export type WorldKind = typeof WORLD_KINDS[number];
export const WRITABLE_TYPES = ["world", "user_profile", "behavior", "workstream"] as const;
export type WritableType = typeof WRITABLE_TYPES[number];
export const LEGACY_TYPES = ["profile", "journal"] as const;
export type LibraryType = WritableType | typeof LEGACY_TYPES[number];
export type FactState = "live" | "history" | "quarantine";

export type Scope = `bot:${string}` | `user:${string}`;
export const botScope = (layer: string): Scope => `bot:${layer}`;
export const userScope = (owner: string): Scope => `user:${owner}`;

export interface FactMeta {
  kind?: WorldKind;
  name?: string;
}

export interface LibraryFact {
  id: string;
  path: string;
  type: LibraryType;
  kind: string | null;
  name: string | null;
  text: string;
  learnedAt: number;
  writer: string | null;
  writerName: string | null;
  messageId: string | null;
  state: FactState;
  scope: Scope;
}

export interface Writer {
  id: string;
  name: string;
}

export const FACT_MAX_CHARS = 1_000;
export const RECALL_DEFAULT_LIMIT = 20;
export const RECALL_MAX_LIMIT = 50;

const db = () => memoryStoreDb();

export function inLibraryTransaction<T>(work: () => T): T {
  const handle = db();
  if (handle.isTransaction) return work();
  handle.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    handle.exec("COMMIT");
    return result;
  } catch (error) {
    handle.exec("ROLLBACK");
    throw error;
  }
}

export function slugOf(name: string): string {
  const slug = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return slug || "untitled";
}

export const normName = (name: string) => foldForMatch(name).normalize("NFKD").replace(/\p{M}/gu, "");

function folderOf(type: LibraryType, kind: string | null): string {
  if (type === "world") return `/bot/${kind}`;
  if (type === "workstream") return "/bot/workstream";
  if (type === "behavior") return "/bot/behavior";
  if (type === "user_profile") return "/user/profile";
  return `/bot/${type}`;
}

const NAMED_TYPES: ReadonlySet<LibraryType> = new Set(["world", "workstream"]);
export const isLegacyType = (type: string): type is typeof LEGACY_TYPES[number] => (LEGACY_TYPES as readonly string[]).includes(type);

interface FileRow { id: string; scope: Scope; type: LibraryType; kind: string | null; name: string | null; norm: string | null; path: string }

function fileByPath(scope: Scope, path: string): FileRow | null {
  return (db().prepare("SELECT id, scope, type, kind, name, norm, path FROM library_files WHERE scope = ? AND path = ?").get(scope, path) as FileRow | undefined) ?? null;
}

export function resolveFile(scope: Scope, type: LibraryType, meta: FactMeta, create: boolean, now = Date.now()): FileRow | null {
  const kind = type === "world" ? meta.kind ?? null : null;
  const folder = folderOf(type, kind);
  if (!NAMED_TYPES.has(type) && !(isLegacyType(type) && meta.name)) {
    const found = fileByPath(scope, folder);
    if (found || !create) return found;
    return insertFile(scope, type, kind, null, folder, now);
  }
  const name = meta.name!.replace(/\s+/g, " ").trim();
  const norm = normName(name);
  const same = db().prepare("SELECT id, scope, type, kind, name, norm, path FROM library_files WHERE scope = ? AND type = ? AND norm = ? AND coalesce(kind, '') = ?")
    .get(scope, type, norm, kind ?? "") as FileRow | undefined;
  if (same || !create) return same ?? null;
  const base = `${folder}/${slugOf(name)}`;
  let path = base;
  for (let n = 2; fileByPath(scope, path); n++) path = `${base}-${n}`;
  return insertFile(scope, type, kind, name, path, now);
}

function insertFile(scope: Scope, type: LibraryType, kind: string | null, name: string | null, path: string, now: number): FileRow {
  const row: FileRow = { id: randomUUID(), scope, type, kind, name, norm: name ? normName(name) : null, path };
  db().prepare("INSERT INTO library_files (id, scope, type, kind, name, norm, path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(row.id, scope, type, kind, name, row.norm, path, now);
  return row;
}

export function libraryGeneration(scope: Scope): "legacy" | "library" {
  const row = db().prepare("SELECT generation FROM library_scopes WHERE scope = ?").get(scope) as { generation: string } | undefined;
  return row?.generation === "library" ? "library" : "legacy";
}

export function libraryCutover(scope: Scope): number | null {
  const row = db().prepare("SELECT imported_at FROM library_scopes WHERE scope = ? AND generation = 'library'").get(scope) as { imported_at: number | null } | undefined;
  return row?.imported_at ?? null;
}

export function libraryRevision(scope: Scope): number {
  const row = db().prepare("SELECT revision FROM library_scopes WHERE scope = ?").get(scope) as { revision: number } | undefined;
  return row?.revision ?? 0;
}

export function setGeneration(scope: Scope, generation: "legacy" | "library", report: unknown, now = Date.now()): void {
  db().prepare("INSERT INTO library_scopes (scope, generation, revision, imported_at, report) VALUES (?, ?, 1, ?, ?) " +
    "ON CONFLICT(scope) DO UPDATE SET generation = excluded.generation, revision = revision + 1, imported_at = excluded.imported_at, report = excluded.report")
    .run(scope, generation, now, report === undefined ? null : JSON.stringify(report));
}

export function scopeReport(scope: Scope): unknown {
  const row = db().prepare("SELECT report FROM library_scopes WHERE scope = ?").get(scope) as { report: string | null } | undefined;
  return row?.report ? JSON.parse(row.report) : null;
}

function bump(scope: Scope): void {
  db().prepare("INSERT INTO library_scopes (scope, generation, revision) VALUES (?, 'library', 1) ON CONFLICT(scope) DO UPDATE SET revision = revision + 1").run(scope);
}

function record(scope: Scope, op: "write" | "forget", fact: object, now: number): void {
  db().prepare("INSERT INTO library_ledger (scope, at, op, fact) VALUES (?, ?, ?, ?)").run(scope, now, op, JSON.stringify(fact));
}

export function ledgerSince(scope: Scope, afterSeq = 0): Array<{ seq: number; at: number; op: "write" | "forget"; fact: StoredFact }> {
  return (db().prepare("SELECT seq, at, op, fact FROM library_ledger WHERE scope = ? AND seq > ? ORDER BY seq").all(scope, afterSeq) as Array<{ seq: number; at: number; op: "write" | "forget"; fact: string }>)
    .map((row) => ({ ...row, fact: JSON.parse(row.fact) as StoredFact }));
}

export function clearLedger(scope: Scope): void {
  db().prepare("DELETE FROM library_ledger WHERE scope = ?").run(scope);
}

export interface StoredFact {
  type: LibraryType;
  kind: string | null;
  name: string | null;
  text: string;
  learnedAt: number;
  writer: string | null;
}

export interface NewFact {
  type: LibraryType;
  meta: FactMeta;
  text: string;
  writer: Writer | null;
  source?: string;
  messageId?: string;
  state?: FactState;
  learnedAt?: number;
  importKey?: string;
}

export type WriteOutcome = { status: "saved" | "known"; path: string; id: string };

export function insertFact(scope: Scope, fact: NewFact, opts: { ledger?: boolean } = {}): WriteOutcome {
  return inLibraryTransaction(() => {
    const now = fact.learnedAt ?? Date.now();
    const file = resolveFile(scope, fact.type, fact.meta, true, now)!;
    const text = fact.text.replace(/\s+/g, " ").trim();
    const ident = factIdentity(foldForMatch(text));
    const state = fact.state ?? "live";
    const known = db().prepare("SELECT id FROM library_facts WHERE file_id = ? AND ident = ? AND state = ?").get(file.id, ident, state) as { id: string } | undefined;
    if (known) return { status: "known", path: file.path, id: known.id };
    if (fact.importKey && db().prepare("SELECT 1 FROM library_facts WHERE import_key = ?").get(fact.importKey)) return { status: "known", path: file.path, id: "" };
    const id = randomUUID();
    db().prepare("INSERT INTO library_facts (id, file_id, text, ident, learned_at, writer, writer_name, source, message_id, state, import_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, file.id, text, ident, now, fact.writer?.id || null, fact.writer?.name || null, fact.source ?? null, fact.messageId ?? null, state, fact.importKey ?? null);
    bump(scope);
    if (opts.ledger !== false && state === "live") record(scope, "write", storedFact(file, text, now, fact.writer?.id ?? null), now);
    return { status: "saved", path: file.path, id };
  });
}

const storedFact = (file: FileRow, text: string, learnedAt: number, writer: string | null): StoredFact => ({ type: file.type, kind: file.kind, name: file.name, text, learnedAt, writer });

export type ForgetOutcome = { status: "forgotten"; path: string } | { status: "missing" } | { status: "foreign"; writerName: string };

export function forgetExact(scope: Scope, type: LibraryType, meta: FactMeta, text: string, onlyBy: string | null): ForgetOutcome {
  return inLibraryTransaction(() => {
    const file = resolveFile(scope, type, meta, false);
    if (!file) return { status: "missing" };
    const ident = factIdentity(foldForMatch(text.replace(/\s+/g, " ").trim()));
    const row = db().prepare("SELECT id, text, learned_at, writer, writer_name FROM library_facts WHERE file_id = ? AND ident = ? AND state = 'live'").get(file.id, ident) as
      { id: string; text: string; learned_at: number; writer: string | null; writer_name: string | null } | undefined;
    if (!row) return { status: "missing" };
    if (onlyBy !== null && row.writer !== onlyBy) return { status: "foreign", writerName: row.writer_name ?? "the person" };
    removeFacts([row.id]);
    bump(scope);
    record(scope, "forget", storedFact(file, row.text, row.learned_at, row.writer), Date.now());
    return { status: "forgotten", path: file.path };
  });
}

export function removeFacts(ids: readonly string[]): void {
  if (!ids.length) return;
  const handle = db();
  const files = new Set<string>();
  for (const id of ids) {
    const row = handle.prepare("SELECT file_id FROM library_facts WHERE id = ?").get(id) as { file_id: string } | undefined;
    if (!row) continue;
    files.add(row.file_id);
    handle.prepare("DELETE FROM library_facts WHERE id = ?").run(id);
  }
  for (const file of files) {
    if (!handle.prepare("SELECT 1 FROM library_facts WHERE file_id = ?").get(file)) handle.prepare("DELETE FROM library_files WHERE id = ?").run(file);
  }
}

export function personForgets(scopes: readonly Scope[], id: string): LibraryFact | null {
  const fact = factsIn(scopes, ["live", "history", "quarantine"]).find((one) => one.id === id);
  if (!fact) return null;
  inLibraryTransaction(() => {
    removeFacts([id]);
    bump(fact.scope);
    if (fact.state === "live") record(fact.scope, "forget", { type: fact.type, kind: fact.kind, name: fact.name, text: fact.text, learnedAt: fact.learnedAt, writer: fact.writer }, Date.now());
  });
  return fact;
}

/** Puts a fact the person removed back as it was: same file, words, date, writer and source message. */
export function restoreFact(fact: LibraryFact): WriteOutcome {
  return insertFact(fact.scope, {
    type: fact.type, meta: { ...(fact.kind ? { kind: fact.kind as FactMeta["kind"] } : {}), ...(fact.name ? { name: fact.name } : {}) }, text: fact.text,
    writer: fact.writer || fact.writerName ? { id: fact.writer ?? "", name: fact.writerName ?? "" } : null, learnedAt: fact.learnedAt, state: fact.state,
    ...(fact.messageId ? { messageId: fact.messageId } : {}),
  });
}

export function deleteScope(scope: Scope): void {
  inLibraryTransaction(() => {
    const handle = db();
    handle.prepare("DELETE FROM library_facts WHERE file_id IN (SELECT id FROM library_files WHERE scope = ?)").run(scope);
    handle.prepare("DELETE FROM library_files WHERE scope = ?").run(scope);
    handle.prepare("DELETE FROM library_ledger WHERE scope = ?").run(scope);
    handle.prepare("DELETE FROM library_scopes WHERE scope = ?").run(scope);
  });
}

export function forgetLibrary(scope: Scope): void {
  inLibraryTransaction(() => {
    deleteScope(scope);
    db().prepare("DELETE FROM library_digests WHERE scope = ?").run(scope);
  });
}

export function moveLibrary(from: Scope, to: Scope): number {
  return inLibraryTransaction(() => {
    const facts = factsIn([from], ["live", "history", "quarantine"]);
    for (const fact of facts) restoreFact({ ...fact, scope: to });
    forgetLibrary(from);
    return facts.length;
  });
}

export function factsIn(scopes: readonly Scope[], states: readonly FactState[] = ["live"]): LibraryFact[] {
  if (!scopes.length || !states.length) return [];
  const rows = db().prepare(
    `SELECT f.id, f.text, f.learned_at, f.writer, f.writer_name, f.message_id, f.state, l.path, l.type, l.kind, l.name, l.scope FROM library_facts f JOIN library_files l ON l.id = f.file_id ` +
    `WHERE l.scope IN (${scopes.map(() => "?").join(", ")}) AND f.state IN (${states.map(() => "?").join(", ")}) ORDER BY l.path, f.learned_at, f.id`,
  ).all(...scopes, ...states) as Array<{ id: string; text: string; learned_at: number; writer: string | null; writer_name: string | null; message_id: string | null; state: FactState; path: string; type: LibraryType; kind: string | null; name: string | null; scope: Scope }>;
  return rows.map((row) => ({ id: row.id, path: row.path, type: row.type, kind: row.kind, name: row.name, text: row.text, learnedAt: row.learned_at, writer: row.writer, writerName: row.writer_name, messageId: row.message_id, state: row.state, scope: row.scope }));
}

const STOP_WORDS = new Set(("a an and are as at be been but by did do does for from had has have he her his i if in into is it its me my no not of on or our she so than that the their them then there these they this to too was we were what when where which who whom why will with you your " +
  "about after all also any can could just more most much only other over same should some such very would").split(" "));

export function recallTokens(text: string): string[] {
  return [...new Set(normName(text).split(/[^\p{L}\p{N}]+/u).filter((word) => word && !STOP_WORDS.has(word)))];
}

export interface RecallAsk {
  query?: string;
  path?: string;
  within?: string;
  limit?: number;
}

export type RecallResult = { facts: LibraryFact[]; mode: "path" | "words" | "substring" | "none" } | { error: string };

function withinMatches(fact: LibraryFact, within: string): boolean {
  if ((WRITABLE_TYPES as readonly string[]).includes(within) || (LEGACY_TYPES as readonly string[]).includes(within)) return fact.type === within;
  const folder = within.replace(/\/+$/, "");
  return fact.path === folder || fact.path.startsWith(`${folder}/`);
}

export function recallFacts(scopes: readonly Scope[], ask: RecallAsk): RecallResult {
  const query = ask.query?.trim() ?? "";
  const path = ask.path?.trim() ?? "";
  if (Boolean(query) === Boolean(path)) return { error: "Give either query (a few words) or path (one file, like /bot/person/sally-kim), not both." };
  const live = factsIn(scopes);
  if (path) {
    const facts = live.filter((fact) => fact.path === path.replace(/\/+$/, ""));
    return { facts, mode: facts.length ? "path" : "none" };
  }
  const limit = ask.limit === undefined ? RECALL_DEFAULT_LIMIT : Math.trunc(ask.limit);
  if (!Number.isFinite(limit) || limit < 1 || limit > RECALL_MAX_LIMIT) return { error: `limit is a whole number from 1 to ${RECALL_MAX_LIMIT}.` };
  const candidates = ask.within ? live.filter((fact) => withinMatches(fact, ask.within!.trim())) : live;
  const newest = (a: LibraryFact, b: LibraryFact) => b.learnedAt - a.learnedAt || a.id.localeCompare(b.id);
  const terms = recallTokens(query);
  const scored = candidates.map((fact) => {
    const words = new Set(recallTokens(`${fact.name ?? ""} ${fact.path.replace(/[/-]/g, " ")} ${fact.text}`));
    return { fact, score: terms.filter((term) => words.has(term)).length };
  }).filter((one) => one.score > 0);
  if (scored.length) return { facts: scored.sort((a, b) => b.score - a.score || newest(a.fact, b.fact)).slice(0, limit).map((one) => one.fact), mode: "words" };
  const needle = normName(query);
  const literal = candidates.filter((fact) => normName(`${fact.name ?? ""} ${fact.path} ${fact.text}`).includes(needle)).sort(newest).slice(0, limit);
  return { facts: literal, mode: literal.length ? "substring" : "none" };
}

export function recentNotesWithin(scope: Scope, budget: number): { facts: LibraryFact[]; omitted: number } {
  const notes = factsIn([scope]).filter((fact) => fact.type !== "behavior" && fact.type !== "journal").sort((a, b) => b.learnedAt - a.learnedAt || a.id.localeCompare(b.id));
  const facts: LibraryFact[] = [];
  let used = 0;
  for (const fact of notes) {
    const size = fact.text.length + fact.path.length + 16;
    if (used + size > budget) break;
    facts.push(fact);
    used += size;
  }
  return { facts, omitted: notes.length - facts.length };
}

export function renderFile(facts: readonly LibraryFact[]): string {
  if (!facts.length) return "";
  const head = facts[0]!;
  const title = head.name ?? head.path;
  return `# ${title}\n\n${facts.map((fact) => `- ${dayOf(fact.learnedAt)} · ${fact.text}${fact.writerName && head.type === "user_profile" ? ` (by ${fact.writerName})` : ""}`).join("\n")}\n`;
}

export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function keepQuarantined(scopes: readonly Scope[], id: string): LibraryFact | null {
  const fact = factsIn(scopes, ["quarantine"]).find((one) => one.id === id);
  if (!fact) return null;
  inLibraryTransaction(() => {
    db().prepare("UPDATE library_facts SET state = 'live' WHERE id = ?").run(id);
    bump(fact.scope);
    record(fact.scope, "write", { type: fact.type, kind: fact.kind, name: fact.name, text: fact.text, learnedAt: fact.learnedAt, writer: fact.writer }, Date.now());
  });
  return { ...fact, state: "live" };
}
