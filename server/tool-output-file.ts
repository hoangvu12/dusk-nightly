import { randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { redactSecretsInText } from "../shared/redact.ts";

export const SPILL_BYTES = 24_000;
export const PREVIEW_BYTES = 16_000;
export const FILE_MAX_BYTES = 49 * 1024 * 1024;
export const AGENT_TOOLS_DIR = "agent-tools";
export const READ_FILE_TOOL = "read_file";
export const DELETED_CHATS_DIR = ".deleted-chats";

/** The marker a deleted chat leaves beside the bots' folders; `folder` is `<task-workspaces>/<bot>/<chat>/agent-tools`. */
export function deletedChatMarker(folder: string): string {
  const chat = dirname(folder);
  return join(dirname(dirname(chat)), DELETED_CHATS_DIR, basename(chat));
}

export const formatted = (n: number) => n.toLocaleString("en-US");

export function utf8Prefix(text: string, bytes: number): string {
  const buffer = Buffer.from(text);
  if (buffer.length <= bytes) return text;
  let end = bytes;
  while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end--;
  return buffer.subarray(0, end).toString();
}

export function lineCount(text: string): number {
  let lines = 0;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) lines++;
  return text.length && !text.endsWith("\n") ? lines + 1 : lines;
}

export function unsavedOutput(text: string, notes = ""): string {
  const preview = utf8Prefix(text, PREVIEW_BYTES);
  return `[The output could not be saved, so only its first ${formatted(Buffer.byteLength(preview))} bytes are below. The tool was not run again.${notes ? ` ${notes}` : ""}]\n${preview}`;
}

function readable(text: string): string {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed) || trimmed.includes("\n")) return text;
  try { return `${JSON.stringify(JSON.parse(trimmed), null, 2)}\n`; } catch { return text; }
}

export function plainDir(dir: string): string {
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("The chat's agent-tools folder is not a plain folder.");
  return dir;
}

function publish(folder: string, text: string): string {
  const deleted = deletedChatMarker(folder);
  if (existsSync(deleted)) throw new Error("The chat was deleted.");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const dir = plainDir(folder);
  const id = randomUUID();
  const temp = join(dir, `.${id}.tmp`);
  const path = join(dir, `${id}.txt`);
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeSync(fd, text);
    closeSync(fd);
    renameSync(temp, path);
    if (existsSync(deleted)) {
      unlinkSync(path);
      throw new Error("The chat was deleted.");
    }
  } catch (error) {
    try { closeSync(fd); } catch {}
    try { unlinkSync(temp); } catch {}
    throw error;
  }
  return path;
}

export interface SaveOptions {
  pathOnly?: boolean;
  sourceCut?: string;
  redact?: (text: string) => string;
  maxInlineBytes?: number;
}

export interface SavedOutput { path: string; bytes: number; lines: number; truncated: boolean }
export interface ToolOutput { text: string; saved?: SavedOutput }

export function saveOutputIn(folder: () => string, text: string, options: SaveOptions = {}): ToolOutput {
  const redact = options.redact ?? redactSecretsInText;
  const [spill, preview] = [Math.min(SPILL_BYTES, options.maxInlineBytes ?? SPILL_BYTES), Math.min(PREVIEW_BYTES, options.maxInlineBytes ?? PREVIEW_BYTES)];
  if (!options.pathOnly && Buffer.byteLength(text) <= spill) {
    return { text: options.sourceCut ? `${text}\n[Before dusk saw it, ${options.sourceCut}]` : text };
  }
  const whole = readable(redact(text));
  const cut = Buffer.byteLength(whole) > FILE_MAX_BYTES;
  const body = cut ? `${utf8Prefix(whole, FILE_MAX_BYTES)}\n[Output cut here: it passed ${formatted(FILE_MAX_BYTES)} bytes.]\n` : whole;
  const notes = [
    ...(options.sourceCut ? [`Before dusk saw it, ${options.sourceCut}`] : []),
    ...(cut ? [`The output passed ${formatted(FILE_MAX_BYTES)} bytes, so the file stops there.`] : []),
  ].join(" ");
  const shown = Buffer.byteLength(body) <= spill ? body : utf8Prefix(body, preview);
  try {
    const path = publish(folder(), body);
    const saved = { path, bytes: Buffer.byteLength(body), lines: lineCount(body), truncated: cut || Boolean(options.sourceCut) };
    const where = `${path} (${formatted(saved.bytes)} bytes, ${formatted(saved.lines)} lines)`;
    if (options.pathOnly) {
      return { saved, text: `[Output written to ${where}. Read parts of it with ${READ_FILE_TOOL}, or pass the whole file to another tool as the argument value "$file:${path}".${notes ? ` ${notes}` : ""}]` };
    }
    const head = shown === body ? "Below is all of it" : `Below are its first ${formatted(Buffer.byteLength(shown))} bytes`;
    return { saved, text: `[Full output saved to ${where}. ${head}; read other line ranges with ${READ_FILE_TOOL} instead of running the tool again.${notes ? ` ${notes}` : ""}]\n${shown}` };
  } catch {
    return { text: unsavedOutput(body, notes) };
  }
}
