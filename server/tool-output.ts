import { lstatSync, readdirSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import { AGENT_TOOLS_DIR, formatted, plainDir, PREVIEW_BYTES, READ_FILE_TOOL, saveOutputIn, type SaveOptions, type ToolOutput, utf8Prefix } from "./tool-output-file.ts";
import { ensureTaskWorkspace, TASK_WORKSPACES_DIR } from "./workspace.ts";

export interface Owner { botId: string; threadId: string }

const FILE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.txt$/;
const MANAGED_PATH = /(?:^|[\\/])agent-tools[\\/]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.txt)$/;

export function agentToolsDir(owner: Owner): string {
  return join(ensureTaskWorkspace(owner.botId, owner.threadId), AGENT_TOOLS_DIR);
}

/** The one place a dusk tool result becomes what the model sees: the text itself when it is small, else a redacted file in
 * the chat's own folder and a notice with its path, size and opening bytes. */
export function saveToolOutput(owner: Owner, text: string, options: SaveOptions = {}): ToolOutput {
  return saveOutputIn(() => agentToolsDir(owner), text, options);
}

/** The managed file a path names, resolved inside the caller's own chat folder: a path string never chooses the folder. */
export function managedOutputPath(owner: Owner, path: string): string | null {
  const name = MANAGED_PATH.exec(path.trim())?.[1] ?? (FILE_NAME.test(path.trim()) ? path.trim() : null);
  if (!name || ![owner.botId, owner.threadId].every((id) => /^[A-Za-z0-9_-]{1,128}$/.test(id))) return null;
  return join(TASK_WORKSPACES_DIR, owner.botId, owner.threadId, AGENT_TOOLS_DIR, name);
}

const READ_DEFAULT_LINES = 2_000;

export interface ReadRange { offset?: number; limit?: number; column?: number }

/** A saved output file's whole text, or why the caller cannot have it. */
export function savedOutputText(owner: Owner, path: string): { text: string; isError?: true } {
  const file = managedOutputPath(owner, path);
  if (!file) return { isError: true, text: `${READ_FILE_TOOL} reads the output files saved in this chat (paths ending in ${AGENT_TOOLS_DIR}/<id>.txt). Use your file or shell tools for other files.` };
  try {
    plainDir(dirname(file));
    if (!lstatSync(file).isFile()) throw new Error("not a file");
    return { text: readFileSync(file, "utf8") };
  } catch {
    return { isError: true, text: `No saved output at ${path} in this chat. It may belong to another chat, or its chat was deleted.` };
  }
}

export function readToolOutput(owner: Owner, path: string, range: ReadRange = {}): { text: string; isError?: boolean } {
  const saved = savedOutputText(owner, path);
  if (saved.isError) return saved;
  const content = saved.text;
  const lines = content.split("\n");
  if (content.endsWith("\n")) lines.pop();
  const total = lines.length;
  const offset = range.offset ?? 1;
  const first = offset < 0 ? Math.max(1, total + offset + 1) : offset;
  if (first > total) return { text: `[Line ${first} is past the end: the file has ${formatted(total)} lines.]` };
  const limit = range.limit ?? READ_DEFAULT_LINES;
  const parts: string[] = [];
  let used = 0;
  let line = first;
  for (; line < first + limit && line <= total; line++) {
    const text = line === first && range.column ? lines[line - 1]!.slice(range.column - 1) : lines[line - 1]!;
    const row = `${String(line).padStart(6)}\t${text}`;
    const size = Buffer.byteLength(row) + 1;
    if (used + size > PREVIEW_BYTES) {
      if (parts.length) break;
      const piece = utf8Prefix(text, PREVIEW_BYTES - 16);
      const column = (range.column ?? 1) + piece.length;
      return { text: `${String(line).padStart(6)}\t${piece}\n[Line ${line} goes on: read again with offset ${line} and column ${column}.]` };
    }
    parts.push(row);
    used += size;
  }
  const last = line - 1;
  const footer = last < total
    ? `[Lines ${first}–${last} of ${formatted(total)}. Continue with offset ${last + 1}.]`
    : `[End of file: ${formatted(total)} lines.]`;
  return { text: `${parts.join("\n")}\n${footer}` };
}

/** Removes the managed output files every bot saved in a deleted chat; nothing else in the chat's folders is touched. */
export function deleteThreadToolOutputs(threadId: string): void {
  let bots: string[];
  try { bots = readdirSync(TASK_WORKSPACES_DIR); } catch { return; }
  for (const bot of bots) {
    const dir = join(TASK_WORKSPACES_DIR, bot, threadId, AGENT_TOOLS_DIR);
    try {
      const stat = lstatSync(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
    } catch { continue; }
    for (const name of readdirSync(dir)) {
      if (FILE_NAME.test(name) || /^\.[0-9a-f-]{36}\.tmp$/.test(name)) {
        try { unlinkSync(join(dir, name)); } catch {}
      }
    }
    try { rmdirSync(dir); } catch {}
  }
}
