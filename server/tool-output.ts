import { lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { AGENT_TOOLS_DIR, DELETED_CHATS_DIR, formatted, plainDir, PREVIEW_BYTES, READ_FILE_TOOL, saveOutputIn, type SaveOptions, type ToolOutput, utf8Prefix } from "./tool-output-file.ts";
import { TASK_WORKSPACES_DIR } from "./workspace.ts";

export interface Owner { botId: string; threadId: string }

const OWNER_ID = /^[A-Za-z0-9_-]{1,128}$/;
const FILE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.txt$/;
const MANAGED_PATH = /(?:^|[\\/])agent-tools[\\/]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.txt)$/;

export function agentToolsDir(owner: Owner): string {
  if (![owner.botId, owner.threadId].every((id) => OWNER_ID.test(id))) throw new Error("Invalid bot or thread id for a chat's outputs.");
  return join(TASK_WORKSPACES_DIR, owner.botId, owner.threadId, AGENT_TOOLS_DIR);
}

export function saveToolOutput(owner: Owner, text: string, options: SaveOptions = {}): ToolOutput {
  return saveOutputIn(() => agentToolsDir(owner), text, options);
}

export function managedOutputPath(owner: Owner, path: string): string | null {
  const name = MANAGED_PATH.exec(path.trim())?.[1] ?? (FILE_NAME.test(path.trim()) ? path.trim() : null);
  if (!name || ![owner.botId, owner.threadId].every((id) => OWNER_ID.test(id))) return null;
  return join(TASK_WORKSPACES_DIR, owner.botId, owner.threadId, AGENT_TOOLS_DIR, name);
}

const READ_DEFAULT_LINES = 2_000;

export interface ReadRange { offset?: number; limit?: number; column?: number }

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

function removeThreadOutputs(threadId: string): void {
  let bots: string[];
  try { bots = readdirSync(TASK_WORKSPACES_DIR).filter((name) => !name.startsWith(".")); } catch { return; }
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

const DELETED_CHATS = join(TASK_WORKSPACES_DIR, DELETED_CHATS_DIR);
const MARKER_KEPT_MS = 24 * 60 * 60 * 1000;

/** Removes the managed output files every bot saved in a deleted chat, and keeps any of them from being saved again;
 * nothing else in the chat's folders is touched. */
export function deleteThreadToolOutputs(threadId: string): void {
  if (!OWNER_ID.test(threadId)) return;
  mkdirSync(DELETED_CHATS, { recursive: true, mode: 0o700 });
  writeFileSync(join(DELETED_CHATS, threadId), "", { mode: 0o600 });
  removeThreadOutputs(threadId);
}

/** Finishes deletions a stop cut short, and forgets chats deleted long enough ago that no turn of theirs still runs. */
export function finishChatDeletions(now = Date.now()): void {
  let markers: string[];
  try { markers = readdirSync(DELETED_CHATS).filter((name) => OWNER_ID.test(name)); } catch { return; }
  for (const threadId of markers) {
    removeThreadOutputs(threadId);
    const marker = join(DELETED_CHATS, threadId);
    try { if (now - statSync(marker).mtimeMs > MARKER_KEPT_MS) unlinkSync(marker); } catch {}
  }
}
