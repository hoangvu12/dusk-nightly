import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

import { redactSecretsInText } from "../shared/redact.ts";
import { AGENT_TOOLS_DIR, FILE_MAX_BYTES, formatted, lineCount, PREVIEW_BYTES, READ_FILE_TOOL, SPILL_BYTES, unsavedOutput, utf8Prefix } from "./tool-output-text.ts";
import { ensureTaskWorkspace, TASK_WORKSPACES_DIR } from "./workspace.ts";

export interface Owner { botId: string; threadId: string }
export interface SavedOutput { path: string; bytes: number; lines: number; truncated: boolean }
export interface ToolOutput { text: string; saved?: SavedOutput }

const FILE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.txt$/;
const MANAGED_PATH = /(?:^|[\\/])agent-tools[\\/]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.txt)$/;

function readable(text: string): string {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed) || trimmed.includes("\n")) return text;
  try { return `${JSON.stringify(JSON.parse(trimmed), null, 2)}\n`; } catch { return text; }
}

function plainDir(dir: string): string {
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("The chat's agent-tools folder is not a plain folder.");
  return dir;
}

function ownDir(owner: Owner): string {
  const dir = join(ensureTaskWorkspace(owner.botId, owner.threadId), AGENT_TOOLS_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return plainDir(dir);
}

function publish(owner: Owner, text: string): string {
  const dir = ownDir(owner);
  const id = randomUUID();
  const temp = join(dir, `.${id}.tmp`);
  const path = join(dir, `${id}.txt`);
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeSync(fd, text);
    closeSync(fd);
    renameSync(temp, path);
  } catch (error) {
    try { closeSync(fd); } catch {}
    try { unlinkSync(temp); } catch {}
    throw error;
  }
  return path;
}

export interface SaveOptions {
  /** write_to_file: save even a small result, and show only where it went */
  force?: boolean;
  /** what an upstream step already left out before dusk saw the output */
  sourceCut?: string;
  redact?: (text: string) => string;
}

/** The one place a dusk tool result becomes what the model sees: the text itself when it is small, else a redacted file in
 * the chat's own folder and a notice with its path, size and opening bytes. */
export function saveToolOutput(owner: Owner, text: string, options: SaveOptions = {}): ToolOutput {
  const redact = options.redact ?? redactSecretsInText;
  if (!options.force && Buffer.byteLength(text) <= SPILL_BYTES) {
    return { text: options.sourceCut ? `${text}\n[Before dusk saw it, ${options.sourceCut}]` : text };
  }
  const whole = readable(redact(text));
  const cut = Buffer.byteLength(whole) > FILE_MAX_BYTES;
  const body = cut ? `${utf8Prefix(whole, FILE_MAX_BYTES)}\n[Output cut here: it passed ${formatted(FILE_MAX_BYTES)} bytes.]\n` : whole;
  const notes = [
    ...(options.sourceCut ? [`Before dusk saw it, ${options.sourceCut}`] : []),
    ...(cut ? [`The output passed ${formatted(FILE_MAX_BYTES)} bytes, so the file stops there.`] : []),
  ].join(" ");
  const shown = Buffer.byteLength(body) <= SPILL_BYTES ? body : utf8Prefix(body, PREVIEW_BYTES);
  try {
    const path = publish(owner, body);
    const saved = { path, bytes: Buffer.byteLength(body), lines: lineCount(body), truncated: cut || Boolean(options.sourceCut) };
    const where = `${path} (${formatted(saved.bytes)} bytes, ${formatted(saved.lines)} lines)`;
    if (options.force) {
      return { saved, text: `[Output written to ${where}. Read parts of it with ${READ_FILE_TOOL}, or pass the whole file to another tool as the argument value "$file:${path}".${notes ? ` ${notes}` : ""}]` };
    }
    const head = shown === body ? "Below is all of it" : `Below are its first ${formatted(Buffer.byteLength(shown))} bytes`;
    return { saved, text: `[Full output saved to ${where}. ${head}; read other line ranges with ${READ_FILE_TOOL} instead of running the tool again.${notes ? ` ${notes}` : ""}]\n${shown}` };
  } catch {
    return { text: unsavedOutput(body, notes) };
  }
}

/** The managed file a path names, resolved inside the caller's own chat folder: a path string never chooses the folder. */
export function managedOutputPath(owner: Owner, path: string): string | null {
  const name = MANAGED_PATH.exec(path.trim())?.[1] ?? (FILE_NAME.test(path.trim()) ? path.trim() : null);
  if (!name || ![owner.botId, owner.threadId].every((id) => /^[A-Za-z0-9_-]{1,128}$/.test(id))) return null;
  return join(TASK_WORKSPACES_DIR, owner.botId, owner.threadId, AGENT_TOOLS_DIR, name);
}

const READ_DEFAULT_LINES = 2_000;

export interface ReadRange { offset?: number; limit?: number; column?: number }

export function readToolOutput(owner: Owner, path: string, range: ReadRange = {}): { text: string; isError?: boolean } {
  const file = managedOutputPath(owner, path);
  if (!file) return { isError: true, text: `${READ_FILE_TOOL} reads the output files saved in this chat (paths ending in ${AGENT_TOOLS_DIR}/<id>.txt). Use your file or shell tools for other files.` };
  let content: string;
  try {
    plainDir(dirname(file));
    const stat = lstatSync(file);
    if (!stat.isFile()) throw new Error("not a file");
    content = readFileSync(file, "utf8");
  } catch {
    return { isError: true, text: `No saved output at ${path} in this chat. It may belong to another chat, or its chat was deleted.` };
  }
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
