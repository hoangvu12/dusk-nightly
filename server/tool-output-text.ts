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
