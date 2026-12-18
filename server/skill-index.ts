export const DESCRIPTIONS_MAX_BYTES = 4_000;
const SHORTEST_DESCRIPTION_BYTES = 24;
const ELLIPSIS = "…";

export interface IndexEntry {
  name: string;
  description: string;
  howToOpen: string;
  uses: number;
}

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

function cut(text: string, maxBytes: number): string {
  if (maxBytes < SHORTEST_DESCRIPTION_BYTES) return "";
  let kept = "";
  for (const char of text) {
    if (bytes(kept + char) + bytes(ELLIPSIS) > maxBytes) break;
    kept += char;
  }
  return `${kept.trimEnd()}${ELLIPSIS}`;
}

function fittedDescriptions(entries: readonly IndexEntry[], budget: number): string[] {
  const descriptions = entries.map((entry) => entry.description);
  let over = descriptions.reduce((sum, description) => sum + bytes(description), 0) - budget;
  const leastUsedFirst = entries.map((_, at) => at).sort((a, b) => entries[a]!.uses - entries[b]!.uses || b - a);
  for (const at of leastUsedFirst) {
    if (over <= 0) break;
    const before = bytes(descriptions[at]!);
    descriptions[at] = cut(descriptions[at]!, before - over);
    over -= before - bytes(descriptions[at]!);
  }
  return descriptions;
}

export function skillIndexBlock(heading: string, guidance: string, entries: readonly IndexEntry[], budget = DESCRIPTIONS_MAX_BYTES): string {
  if (!entries.length) return "";
  const descriptions = fittedDescriptions(entries, budget);
  const lines = entries.map((entry, at) => [`- ${entry.name}:`, descriptions[at], entry.howToOpen].filter(Boolean).join(" "));
  return `\n\n${heading}:\n${lines.join("\n")}\n${guidance}`;
}
