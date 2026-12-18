import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";

const threadSkillsPath = (botId: string) => join(DATA_DIR, "skill-state", botId, "thread-skills.json");
const schema = z.record(z.string(), z.array(z.string()));

function read(botId: string): Record<string, string[]> {
  try {
    const parsed = schema.safeParse(JSON.parse(readFileSync(threadSkillsPath(botId), "utf8")));
    if (parsed.success) return parsed.data;
  } catch {}
  return {};
}

export function threadSkills(botId: string, threadId: string): string[] {
  return read(botId)[threadId] ?? [];
}

export function setThreadSkills(botId: string, threadId: string, names: readonly string[]): void {
  const path = threadSkillsPath(botId);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify({ ...read(botId), [threadId]: [...names] }, null, 2)}\n`, { mode: 0o600 });
}
