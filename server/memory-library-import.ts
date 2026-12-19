import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { baseBotId, isLayerId } from "./audience.ts";
import { decryptBrowserState, encryptBrowserState } from "./browser-sites.ts";
import { parseGeneral } from "./general-memory.ts";
import { factIdentity, isExpired, parseMemoryEntries, RULE_PREFIX, standingRule } from "./memory-entries.ts";
import { factsOf, syncWorkspaceFacts } from "./memory-facts.ts";
import {
  botScope, clearLedger, deleteScope, inLibraryTransaction, insertFact, ledgerSince, libraryGeneration, scopeReport, setGeneration,
  type FactState, type LibraryType, type Scope, type StoredFact,
} from "./memory-library.ts";
import { looksLikeInstruction } from "./memory-trust.ts";
import { memoryStoreDb } from "./message-db.ts";
import { contactDetail } from "./host/vault-contacts.ts";
import { isArchiveTopic, parseTopicHeader, topicBody } from "../shared/memory-topics.ts";
import { isMemorySeed, syncMemoryIndex, workspaceDir, WORKSPACES_DIR } from "./workspace.ts";

const UNVERIFIED_FILE = "memory/unverified.md";
const IMPORTED_TOPIC = /^imported-[^/]+\.md$/;
const LOG_DAY = /^memory\/log\/(\d{4}-\d{2}-\d{2})\.md$/;
const LOG_MONTH = /^memory\/log\/\d{4}-\d{2}\.md$/;
const LOG_LINE = /^\s*-\s*(\d{2}):(\d{2}) · (?:from [^·\n]* · )?(.*)$/;
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+/;

export interface ImportItem {
  key: string;
  type: LibraryType;
  name: string | null;
  text: string;
  state: FactState;
  learnedAt: number;
  messageId?: string;
  writerName?: string;
  writerId?: string;
}

export interface ImportReport {
  inputs: number;
  mapped: number;
  history: number;
  quarantined: number;
  skipped: number;
  duplicates: number;
  importedAt?: number;
  backup?: string;
}

export interface ImportPlan {
  scope: Scope;
  layer: string;
  files: Record<string, string>;
  hash: string;
  items: ImportItem[];
  skipped: number;
}

function legacyFiles(layer: string): Record<string, string> {
  const root = workspaceDir(layer);
  const out: Record<string, string> = {};
  const add = (path: string) => {
    try {
      if (lstatSync(path).isFile()) out[relative(root, path).split("\\").join("/")] = readFileSync(path, "utf8");
    } catch {
    }
  };
  add(join(root, "MEMORY.md"));
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isDirectory()) walk(path);
      else if (stat.isFile() && name.endsWith(".md")) add(path);
    }
  };
  walk(join(root, "memory"));
  if (out["MEMORY.md"] !== undefined && isMemorySeed(out["MEMORY.md"])) delete out["MEMORY.md"];
  return out;
}

const hashOf = (files: Record<string, string>) => createHash("sha256").update(JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)))).digest("hex");
const dayMs = (day: string, hour = 12, minute = 0) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), hour, minute);

function verifiedRuleRows(layer: string): Map<string, string> {
  const rows = memoryStoreDb().prepare("SELECT ident, message_id FROM standing_rules WHERE owner = ?").all(layer) as Array<{ ident: string; message_id: string }>;
  return new Map(rows.map((row) => [row.ident, row.message_id]));
}

export function planLibraryImport(layer: string, today: string, importedAt = Date.now()): ImportPlan {
  const files = legacyFiles(layer);
  return { layer, files, hash: hashOf(files), ...itemsOf(layer, files, today, importedAt) };
}

function itemsOf(layer: string, files: Record<string, string>, today: string, importedAt: number): { scope: Scope; items: ImportItem[]; skipped: number } {
  const scope = botScope(layer);
  const rules = verifiedRuleRows(layer);
  const forgotten = new Set(factsOf([layer], ["suppressed"]).map((fact) => fact.ident));
  const items: ImportItem[] = [];
  let skipped = 0;
  const keyOf = (path: string, position: number, text: string) => `${scope}|${path}|${createHash("sha256").update(text).digest("hex").slice(0, 16)}|${position}`;
  const classify = (text: string, fallback: FactState): FactState =>
    contactDetail(text) || looksLikeInstruction(text) ? "quarantine" : fallback;

  const entriesOf = (path: string, raw: string, type: LibraryType, name: string | null, baseState: (struck: boolean, expired: boolean) => FactState) => {
    const lines = raw.split("\n");
    const covered = new Set<number>();
    for (const entry of parseMemoryEntries(raw)) {
      for (let line = entry.line; line < entry.end; line++) covered.add(line);
      const extra = lines.slice(entry.line + 1, entry.end).map((line) => line.trim()).filter(Boolean).join(" ");
      const body = `${entry.body}${extra ? ` ${extra}` : ""}`.trim();
      if (!body) {
        skipped++;
        continue;
      }
      if (forgotten.has(factIdentity(entry.body))) {
        skipped++;
        continue;
      }
      const expired = isExpired(entry, today);
      const rule = standingRule(entry.body) && rules.has(factIdentity(entry.body)) && !entry.struck && !expired;
      const until = entry.until && !entry.struck ? ` (until ${entry.until})` : "";
      const marks = entry.struck ? " (no longer true)" : expired ? ` (held until ${entry.until})` : "";
      const text = rule ? body.slice(RULE_PREFIX.length) : `${body}${until && !expired ? until : ""}${marks}`;
      const state = rule ? "live" : classify(text, baseState(entry.struck, expired));
      items.push({ key: keyOf(path, entry.line, entry.raw), type: rule ? "behavior" : type, name: rule ? null : name, text, state,
        learnedAt: dayMs(entry.date), ...(rule ? { messageId: rules.get(factIdentity(entry.body)) } : {}) });
    }
    const bodyStart = type === "profile" && name ? raw.length - topicBody(raw).length : 0;
    let offset = 0;
    lines.forEach((line, index) => {
      const at = offset;
      offset += line.length + 1;
      if (covered.has(index) || at < bodyStart || !line.trim() || /^\s*#/.test(line) || /^---\s*$/.test(line)) return;
      const text = line.replace(BULLET, "").trim();
      if (!text || forgotten.has(factIdentity(text))) {
        skipped++;
        return;
      }
      items.push({ key: keyOf(path, index, line), type, name, text, state: classify(text, "live"), learnedAt: importedAt });
    });
  };

  for (const [path, raw] of Object.entries(files)) {
    if (path === "MEMORY.md") entriesOf(path, raw, "profile", null, (struck, expired) => (struck || expired ? "history" : "live"));
    else if (path === UNVERIFIED_FILE) entriesOf(path, raw, "profile", "Unverified notes", () => "quarantine");
    else if (path.startsWith("memory/log/")) {
      const day = LOG_DAY.exec(path)?.[1];
      let heading = day ?? null;
      raw.split("\n").forEach((line, index) => {
        const head = /^##\s+(\d{4}-\d{2}-\d{2})/.exec(line);
        if (head) {
          heading = head[1]!;
          return;
        }
        if (!line.trim() || /^\s*#/.test(line)) return;
        const m = LOG_LINE.exec(line);
        const text = (m ? m[3]! : line.replace(BULLET, "")).trim();
        if (!text || !heading || (!day && !LOG_MONTH.test(path))) {
          skipped++;
          return;
        }
        items.push({ key: keyOf(path, index, line), type: "journal", name: null, text, state: classify(text, "live"),
          learnedAt: dayMs(heading, m ? Number(m[1]) : 12, m ? Number(m[2]) : 0) });
      });
    } else if (path.startsWith("memory/") && !path.slice("memory/".length).includes("/")) {
      const topic = path.slice("memory/".length);
      if (isArchiveTopic(topic)) entriesOf(path, raw, "journal", null, (struck, expired) => (struck || expired ? "history" : "live"));
      else if (IMPORTED_TOPIC.test(topic)) entriesOf(path, raw, "profile", parseTopicHeader(raw).title ?? topic.replace(/\.md$/, ""), () => "quarantine");
      else entriesOf(path, raw, "profile", parseTopicHeader(raw).title ?? topic.replace(/\.md$/, ""), (struck, expired) => (struck || expired ? "history" : "live"));
    } else {
      skipped += raw.split("\n").filter((line) => line.trim()).length;
    }
  }
  return { scope, items, skipped };
}

export function planProfileImport(owner: string, aboutMe: string, writerByName: (name: string) => string | undefined): { scope: Scope; items: ImportItem[]; kept: string } {
  const scope: Scope = `user:${owner}`;
  const items: ImportItem[] = [];
  const learnedLines = new Set<number>();
  for (const line of parseGeneral(aboutMe)) {
    if (!line.learned) continue;
    learnedLines.add(line.line);
    const state: FactState = contactDetail(line.fact) || looksLikeInstruction(line.fact) ? "quarantine" : "live";
    items.push({ key: `${scope}|about-me|${createHash("sha256").update(line.raw).digest("hex").slice(0, 16)}|${line.line}`, type: "user_profile", name: null,
      text: line.fact, state, learnedAt: dayMs(line.date!), writerName: line.by ?? undefined, writerId: line.by ? writerByName(line.by) : undefined });
  }
  return { scope, items, kept: aboutMe.split("\n").filter((_, index) => !learnedLines.has(index)).join("\n") };
}

function insertItems(scope: Scope, items: readonly ImportItem[], ledger = false): ImportReport {
  const report: ImportReport = { inputs: items.length, mapped: 0, history: 0, quarantined: 0, skipped: 0, duplicates: 0 };
  for (const item of items) {
    const outcome = insertFact(scope, {
      type: item.type, meta: item.name ? { name: item.name } : {}, text: item.text, state: item.state, learnedAt: item.learnedAt, importKey: item.key,
      writer: item.writerName ? { id: item.writerId ?? "", name: item.writerName } : null, source: "import", ...(item.messageId ? { messageId: item.messageId } : {}),
    }, { ledger });
    if (outcome.status === "known") report.duplicates++;
    else if (item.state === "history") report.history++;
    else if (item.state === "quarantine") report.quarantined++;
    else report.mapped++;
  }
  return report;
}

export interface Sealer {
  seal(text: string): Buffer;
  open(data: Buffer): string;
}

export function backupSealer(dataDir: string): Sealer {
  const keyFile = join(dataDir, "memory-backups", "key");
  const key = (): string => {
    try {
      const existing = readFileSync(keyFile, "utf8").trim();
      if (/^[0-9a-f]{64}$/u.test(existing)) return existing;
    } catch {
    }
    const made = randomBytes(32).toString("hex");
    mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 });
    writeFileAtomic(keyFile, `${made}\n`, { mode: 0o600 });
    return made;
  };
  return { seal: (text) => encryptBrowserState(text, key()), open: (data) => decryptBrowserState(data, key()) };
}

interface Backup {
  scope: Scope;
  hash: string;
  files: Record<string, string>;
  rules: Array<{ ident: string; message_id: string; created_at: number }>;
  aboutMe?: string;
  takenAt: number;
}

const backupDir = (dataDir: string, scope: Scope) => join(dataDir, "memory-backups", createHash("sha256").update(scope).digest("hex").slice(0, 24));

function writeBackup(dataDir: string, sealer: Sealer, backup: Backup): string {
  const dir = backupDir(dataDir, backup.scope);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${backup.takenAt}.enc`);
  writeFileAtomic(file, sealer.seal(JSON.stringify(backup)), { mode: 0o600 });
  return file;
}

function latestBackup(dataDir: string, sealer: Sealer, scope: Scope): Backup | null {
  const dir = backupDir(dataDir, scope);
  if (!existsSync(dir)) return null;
  const newest = readdirSync(dir).filter((name) => /^\d+\.enc$/.test(name)).sort((a, b) => Number(b.slice(0, -4)) - Number(a.slice(0, -4)))[0];
  return newest ? JSON.parse(sealer.open(readFileSync(join(dir, newest)))) as Backup : null;
}

export type ApplyResult = { ok: true; report: ImportReport } | { ok: false; error: string };

export function applyLibraryImport(plan: ImportPlan, deps: { dataDir: string; sealer: Sealer; now?: number }): ApplyResult {
  const now = deps.now ?? Date.now();
  if (libraryGeneration(plan.scope) === "library") return { ok: false, error: "This memory was imported already." };
  const rules = memoryStoreDb().prepare("SELECT ident, message_id, created_at FROM standing_rules WHERE owner = ?").all(plan.layer) as Backup["rules"];
  const backup = writeBackup(deps.dataDir, deps.sealer, { scope: plan.scope, hash: plan.hash, files: plan.files, rules, takenAt: now });
  if (hashOf(legacyFiles(plan.layer)) !== plan.hash) return { ok: false, error: "The memory files changed while they were being imported; import again." };
  const report = inLibraryTransaction(() => {
    const counted = insertItems(plan.scope, plan.items);
    const summary: ImportReport = { ...counted, inputs: counted.inputs + plan.skipped, skipped: plan.skipped, importedAt: now, backup };
    if (summary.mapped + summary.history + summary.quarantined + summary.duplicates + summary.skipped !== summary.inputs) throw new Error("import count mismatch");
    setGeneration(plan.scope, "library", summary, now);
    clearLedger(plan.scope);
    return summary;
  });
  const root = workspaceDir(plan.layer);
  for (const path of Object.keys(plan.files)) rmSync(join(root, path), { force: true });
  syncMemoryIndex(plan.layer);
  syncWorkspaceFacts(plan.layer);
  return { ok: true, report };
}

export function applyProfileImport(plan: ReturnType<typeof planProfileImport>, aboutMe: { read(): string; write(text: string): void }, deps: { dataDir: string; sealer: Sealer; now?: number }): ApplyResult {
  const now = deps.now ?? Date.now();
  if (libraryGeneration(plan.scope) === "library") return { ok: false, error: "This profile was imported already." };
  const before = aboutMe.read();
  const backup = writeBackup(deps.dataDir, deps.sealer, { scope: plan.scope, hash: hashOf({ aboutMe: before }), files: {}, rules: [], aboutMe: before, takenAt: now });
  const report = inLibraryTransaction(() => {
    const counted = insertItems(plan.scope, plan.items);
    const summary: ImportReport = { ...counted, importedAt: now, backup };
    setGeneration(plan.scope, "library", summary, now);
    clearLedger(plan.scope);
    return summary;
  });
  if (plan.items.length) aboutMe.write(plan.kept);
  return { ok: true, report };
}

const entryLine = (fact: StoredFact) => `- ${new Date(fact.learnedAt).toISOString().slice(0, 10)} · ${fact.type === "behavior" ? RULE_PREFIX : ""}${fact.text}`;

function legacyTopicFor(fact: StoredFact): string {
  const slug = (fact.name ?? fact.type).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "notes";
  return `memory/${fact.type === "workstream" ? "project-" : ""}${slug}.md`;
}

export function restoreLegacy(scope: Scope, deps: { dataDir: string; sealer: Sealer; aboutMe?: { read(): string; write(text: string): void } }): { ok: true; replayed: number } | { ok: false; error: string } {
  if (libraryGeneration(scope) !== "library") return { ok: false, error: "This memory is not in the library." };
  const backup = latestBackup(deps.dataDir, deps.sealer, scope);
  if (!backup) return { ok: false, error: "No backup of the old memory was found, so nothing was changed." };
  const changes = ledgerSince(scope);
  const files = { ...backup.files };
  const rules = [...backup.rules];
  const append = (path: string, line: string, title: string | null) => {
    const head = files[path] ?? (path === "MEMORY.md" ? "# Memory\n" : `---\ntitle: ${title ?? "Notes"}\n---\n`);
    files[path] = `${head}${head.endsWith("\n") ? "" : "\n"}${line}\n`;
  };
  let about = backup.aboutMe;
  const writes = changes.filter((change) => change.op === "write");
  const forgets = changes.filter((change) => change.op === "forget");
  for (const { fact } of writes) {
    if (fact.type === "user_profile") about = `${about ?? ""}${about && !about.endsWith("\n") ? "\n" : ""}- ${new Date(fact.learnedAt).toISOString().slice(0, 10)} · learned by ${fact.writer ?? "a bot"} · ${fact.text}\n`;
    else if (fact.type === "behavior") {
      append("MEMORY.md", entryLine(fact), null);
      rules.push({ ident: factIdentity(RULE_PREFIX + fact.text), message_id: "restored", created_at: fact.learnedAt });
    } else append(fact.type === "world" || fact.type === "workstream" ? legacyTopicFor(fact) : "MEMORY.md", entryLine(fact), fact.name);
  }
  for (const { fact } of forgets) {
    const words = fact.text.replace(/\s+/g, " ").trim();
    for (const [path, text] of Object.entries(files)) files[path] = text.split("\n").filter((line) => !line.replace(/\s+/g, " ").includes(words)).join("\n");
    if (about !== undefined) about = about.split("\n").filter((line) => !line.replace(/\s+/g, " ").includes(words)).join("\n");
  }
  const root = workspaceDir(scope.slice("bot:".length));
  if (scope.startsWith("bot:")) {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true, mode: 0o700 });
      writeFileAtomic(join(root, path), text, { mode: 0o600 });
    }
    const layer = scope.slice("bot:".length);
    const insert = memoryStoreDb().prepare("INSERT OR IGNORE INTO standing_rules (owner, ident, message_id, created_at) VALUES (?, ?, ?, ?)");
    for (const rule of rules) insert.run(layer, rule.ident, rule.message_id, rule.created_at);
    syncMemoryIndex(layer);
    syncWorkspaceFacts(layer);
  } else if (about !== undefined && deps.aboutMe) deps.aboutMe.write(about);
  deleteScope(scope);
  setGeneration(scope, "legacy", { rolledBack: true, at: Date.now() });
  return { ok: true, replayed: changes.length };
}

export const rolledBack = (scope: Scope) => (scopeReport(scope) as { rolledBack?: boolean } | null)?.rolledBack === true;

export function importLegacyMemory(deps: { dataDir: string; layers: readonly string[]; today: string; profile: { owner: string; aboutMe: { read(): string; write(text: string): void }; writerByName(name: string): string | undefined } | null }):
  { layers: number; facts: number; failed: string[] } {
  const sealer = backupSealer(deps.dataDir);
  const out = { layers: 0, facts: 0, failed: [] as string[] };
  let onDisk: string[] = [];
  try {
    onDisk = readdirSync(WORKSPACES_DIR).filter((name) => /^[\w:.-]{1,200}$/.test(name));
  } catch {
  }
  for (const layer of new Set([...deps.layers, ...onDisk])) {
    const scope = botScope(layer);
    if (libraryGeneration(scope) === "library" || rolledBack(scope)) continue;
    const applied = applyLibraryImport(planLibraryImport(layer, deps.today), { dataDir: deps.dataDir, sealer });
    if (!applied.ok) {
      out.failed.push(`${layer}: ${applied.error}`);
      continue;
    }
    out.layers++;
    out.facts += applied.report.inputs;
  }
  const profile = deps.profile;
  if (profile && libraryGeneration(`user:${profile.owner}`) !== "library" && !rolledBack(`user:${profile.owner}`)) {
    const applied = applyProfileImport(planProfileImport(profile.owner, profile.aboutMe.read(), profile.writerByName), profile.aboutMe, { dataDir: deps.dataDir, sealer });
    if (applied.ok) out.facts += applied.report.inputs;
    else out.failed.push(`profile: ${applied.error}`);
  }
  return out;
}

export function memoryLayersOf(bots: readonly string[]): string[] {
  const known = new Set(bots);
  let names: string[] = [];
  try { names = readdirSync(WORKSPACES_DIR); } catch {}
  return [...bots, ...names.filter((name) => isLayerId(name) && known.has(baseBotId(name)))];
}

export function importMemoryText(layer: string, path: string, text: string, today: string): number {
  const report = insertItems(botScope(layer), itemsOf(layer, { [path]: text }, today, Date.now()).items, true);
  return report.mapped + report.history + report.quarantined;
}
