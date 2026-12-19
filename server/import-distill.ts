import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { DISTILL_CHUNK_CHARS } from "../shared/memory-distill.ts";
import { factIdentity } from "./memory-entries.ts";
import { annotateFact } from "./memory-facts.ts";
import { importMemoryText } from "./memory-library-import.ts";
import { journalMemoryWrite } from "./memory-journal.ts";
import { ensureWorkspace, memoryDate, memoryEntry, readMemoryTopic } from "./workspace.ts";

const MAX_IMPORT_CHUNKS = 10;

export const importDistillBody = z.object({
  from: z.string().trim().min(1).max(60),
  chunks: z.array(z.string().min(1).max(DISTILL_CHUNK_CHARS + 200)).min(1).max(MAX_IMPORT_CHUNKS),
}).strict();

function importedTopic(from: string): string {
  return `imported-${from.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "notes"}.md`;
}

const isHeadingOrLabel = (line: string) => line.startsWith("#") || line.endsWith(":");
const notesOf = (chunk: string) => chunk.split(/\r?\n/)
  .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
  .filter((line) => line && !isHeadingOrLabel(line));

export function keepImported(botId: string, from: string, chunks: readonly string[]): number {
  const topic = importedTopic(from);
  const path = `memory/${topic}`;
  ensureWorkspace(botId);
  const existing = readMemoryTopic(botId, topic);
  const held = new Set((existing ?? "").split("\n").map((line) => factIdentity(line.replace(/^- \d{4}-\d{2}-\d{2} · (?:from [^·\n]* · )?/, ""))));
  const fresh = [...new Set(chunks.flatMap(notesOf))].filter((note) => !held.has(factIdentity(note)));
  if (!fresh.length) return 0;
  const head = existing?.trim() ? existing.replace(/\s+$/, "")
    : `---\ntitle: From ${from}\ndescription: Notes imported from ${from}, as it kept them. Unverified: found when a search needs them, never loaded every session.\n---\n`;
  const source = `${from} import, unverified`;
  const text = `${head}\n${fresh.map((note) => memoryEntry(note, { source })).join("\n")}\n`;
  journalMemoryWrite(botId, path, text, { actor: "import", via: "import-distill" });
  importMemoryText(botId, path, text, memoryDate());
  for (const note of fresh) annotateFact(botId, path, note, { source: "import" });
  return fresh.length;
}

const legacyWaitingSchema = z.record(z.string(), z.object({ from: z.string(), chunks: z.array(z.string()) }));

const LEGACY_WAITING_IMPORTS_FILE = "import-distill.json";

export function keepLegacyWaitingImports(dataDir: string, botExists: (botId: string) => boolean): void {
  const file = join(dataDir, LEGACY_WAITING_IMPORTS_FILE);
  let waiting: z.infer<typeof legacyWaitingSchema>;
  try {
    const parsed = legacyWaitingSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.success) return;
    waiting = parsed.data;
  } catch {
    return;
  }
  for (const [botId, { from, chunks }] of Object.entries(waiting)) {
    if (!botExists(botId) || !chunks.length) continue;
    keepImported(botId, from, chunks);
  }
  rmSync(file, { force: true });
}
