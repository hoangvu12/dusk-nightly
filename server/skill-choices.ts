import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";

const choicesPath = (botId: string) => join(DATA_DIR, "skill-state", botId, "imported-skills.json");

const choicesSchema = z.object({ off: z.array(z.string()), on: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)).default({}) });
export type SkillChoices = z.infer<typeof choicesSchema>;

export function readSkillChoices(botId: string): SkillChoices {
  try {
    const parsed = choicesSchema.safeParse(JSON.parse(readFileSync(choicesPath(botId), "utf8")));
    if (parsed.success) return parsed.data;
  } catch {}
  return { off: [], on: {} };
}

export function writeSkillChoices(botId: string, choices: SkillChoices): void {
  mkdirSync(dirname(choicesPath(botId)), { recursive: true, mode: 0o700 });
  writeFileAtomic(choicesPath(botId), `${JSON.stringify(choices, null, 2)}\n`, { mode: 0o600 });
}

export function skillsOffFor(botId: string): ReadonlySet<string> {
  return new Set(readSkillChoices(botId).off);
}

export function setSkillOff(botId: string, name: string, off: boolean): void {
  const choices = readSkillChoices(botId);
  const others = choices.off.filter((other) => other !== name);
  writeSkillChoices(botId, { ...choices, off: off ? [...others, name].sort() : others });
}
