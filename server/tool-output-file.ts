import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

import { redactSecretsInText } from "../shared/redact.ts";

export const SPILL_BYTES = 24_000;
export const PREVIEW_BYTES = 16_000;
export const FILE_MAX_BYTES = 49 * 1024 * 1024;
export const AGENT_TOOLS_DIR = "agent-tools";
export const READ_FILE_TOOL = "read_file";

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

/** What the model gets when its output could not be saved: the opening bytes and that nothing ran twice. */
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
  /** a server's own lower result limit: the most shown inline, whether whole or as a preview */
  inline?: number;
}

export interface SavedOutput { path: string; bytes: number; lines: number; truncated: boolean }
export interface ToolOutput { text: string; saved?: SavedOutput }

/** A tool's output as the model sees it: the text itself when small, else a redacted file in `folder` and a notice with
 * its path, size and opening bytes. */
export function saveOutputIn(folder: () => string, text: string, options: SaveOptions = {}): ToolOutput {
  const redact = options.redact ?? redactSecretsInText;
  const [spill, preview] = [Math.min(SPILL_BYTES, options.inline ?? SPILL_BYTES), Math.min(PREVIEW_BYTES, options.inline ?? PREVIEW_BYTES)];
  if (!options.force && Buffer.byteLength(text) <= spill) {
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
    if (options.force) {
      return { saved, text: `[Output written to ${where}. Read parts of it with ${READ_FILE_TOOL}, or pass the whole file to another tool as the argument value "$file:${path}".${notes ? ` ${notes}` : ""}]` };
    }
    const head = shown === body ? "Below is all of it" : `Below are its first ${formatted(Buffer.byteLength(shown))} bytes`;
    return { saved, text: `[Full output saved to ${where}. ${head}; read other line ranges with ${READ_FILE_TOOL} instead of running the tool again.${notes ? ` ${notes}` : ""}]\n${shown}` };
  } catch {
    return { text: unsavedOutput(body, notes) };
  }
}
