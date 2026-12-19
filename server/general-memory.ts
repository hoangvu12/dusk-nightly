import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { alwaysCore, factIdentity } from "./memory-entries.ts";
import { BLOCKED_LINE, looksLikeInstruction } from "./memory-trust.ts";

/** Learned lines loaded into every turn beyond the person's own lines; the rest reach a turn through recall. */
export const GENERAL_LOAD_CHARS = 2_000;
/** Health and safety lines always load, up to this much, newest first. */
export const GENERAL_PINNED_CHARS = 1_000;
const HISTORY_MAX = 300;

const LEARNED = /^\s*-\s*(\d{4}-\d{2}-\d{2}) · learned by ([^·\n]*?) · (.*)$/;
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+/;

export interface GeneralLine {
  line: number;
  raw: string;
  fact: string;
  learned: boolean;
  date: string | null;
  by: string | null;
}

/** Every non-blank line except headings is one fact; the person's own lines have no date. */
export function parseGeneral(text: string): GeneralLine[] {
  const out: GeneralLine[] = [];
  text.split("\n").forEach((raw, line) => {
    if (!raw.trim() || /^\s*#/.test(raw)) return;
    const m = LEARNED.exec(raw);
    if (m) out.push({ line, raw, fact: m[3]!.trim(), learned: true, date: m[1]!, by: m[2]!.trim() });
    else out.push({ line, raw, fact: raw.replace(BULLET, "").trim(), learned: false, date: null, by: null });
  });
  return out;
}

const newestFirst = (a: GeneralLine, b: GeneralLine) => (b.date ?? "").localeCompare(a.date ?? "") || b.line - a.line;

/** The text a turn loads: the person's own lines and health or safety facts always, then the newest learned lines
 * within `budget`. Unchanged (the same bytes) when everything fits, so the cached prompt prefix stays the same. */
export function generalForPrompt(raw: string, budget = GENERAL_LOAD_CHARS): { text: string; omitted: GeneralLine[] } {
  const planted = new Set(parseGeneral(raw).filter((entry) => entry.learned && looksLikeInstruction(entry.fact)).map((entry) => entry.line));
  const text = planted.size ? raw.split("\n").map((line, index) => (planted.has(index) ? `- ${BLOCKED_LINE}` : line)).join("\n") : raw;
  const learned = parseGeneral(text).filter((entry) => entry.learned);
  if (learned.reduce((sum, entry) => sum + entry.raw.length + 1, 0) <= budget) return { text, omitted: [] };
  const keep = new Set<number>();
  let used = 0;
  let pinned = 0;
  for (const entry of [...learned].sort((a, b) => Number(alwaysCore(b.fact)) - Number(alwaysCore(a.fact)) || newestFirst(a, b))) {
    const size = entry.raw.length + 1;
    const pin = alwaysCore(entry.fact) && pinned + size <= GENERAL_PINNED_CHARS;
    if (!pin && used + size > budget) continue;
    keep.add(entry.line);
    used += size;
    if (pin) pinned += size;
  }
  const omitted = learned.filter((entry) => !keep.has(entry.line));
  const drop = new Set(omitted.map((entry) => entry.line));
  return { text: text.split("\n").filter((_, index) => !drop.has(index)).join("\n"), omitted };
}

export type HistoryReason = "duplicate" | "replaced" | "trimmed";

export interface HistoryEntry {
  id: string;
  line: string;
  fact: string;
  reason: HistoryReason;
  by?: string;
  at: number;
}

function historyPath(): string {
  return join(DATA_DIR, "general-memory-history.json");
}

export function listGeneralHistory(): HistoryEntry[] {
  try {
    const parsed = JSON.parse(readFileSync(historyPath(), "utf8")) as { entries?: unknown };
    return (Array.isArray(parsed.entries) ? parsed.entries : []).filter((entry): entry is HistoryEntry =>
      Boolean(entry) && typeof entry.id === "string" && typeof entry.line === "string" && typeof entry.fact === "string" && typeof entry.at === "number"
      && ["duplicate", "replaced", "trimmed"].includes(entry.reason));
  } catch {
    return [];
  }
}

function saveHistory(entries: readonly HistoryEntry[]): void {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  writeFileAtomic(historyPath(), `${JSON.stringify({ entries: entries.slice(-HISTORY_MAX) }, null, 2)}\n`, { mode: 0o600 });
}

/** Puts a line back into About me, as it was; the history keeps no copy of it after. */
export function restoreGeneralHistory(id: string, aboutMe: string): { aboutMe: string; entry: HistoryEntry } | null {
  const entries = listGeneralHistory();
  const entry = entries.find((item) => item.id === id);
  if (!entry) return null;
  const present = parseGeneral(aboutMe).some((line) => factIdentity(line.fact) === factIdentity(entry.fact));
  const base = aboutMe.replace(/\s+$/, "");
  const next = present ? aboutMe : base ? `${base}\n${entry.line}` : entry.line;
  saveHistory(entries.filter((item) => item.id !== id));
  return { aboutMe: next, entry };
}
