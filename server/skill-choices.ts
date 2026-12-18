import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

import { readSavedStateOrEmpty, writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";

const choicesPath = (botId: string) => join(DATA_DIR, "skill-state", botId, "imported-skills.json");

const choicesSchema = z.object({
  off: z.array(z.string()),
  on: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)).default({}),
  onlyOn: z.array(z.string()).optional(),
});
export type SkillChoices = z.infer<typeof choicesSchema>;

export function readSkillChoices(botId: string): SkillChoices {
  return readSavedStateOrEmpty(choicesPath(botId), choicesSchema, { off: [], on: {} });
}

export function writeSkillChoices(botId: string, choices: SkillChoices): void {
  mkdirSync(dirname(choicesPath(botId)), { recursive: true, mode: 0o700 });
  writeFileAtomic(choicesPath(botId), `${JSON.stringify(choices, null, 2)}\n`, { mode: 0o600 });
}

/** `assigned`: a library skill given to this bot by name, which a focused bot keeps. */
export const choiceOff = (choices: SkillChoices, name: string, assigned = false): boolean =>
  choices.off.includes(name) || (!assigned && choices.onlyOn !== undefined && !choices.onlyOn.includes(name));

export function borrowedSkillOffFor(botId: string): (name: string) => boolean {
  const choices = readSkillChoices(botId);
  return (name) => choiceOff(choices, name);
}

export function withSkillChoice(choices: SkillChoices, name: string, on: boolean): SkillChoices {
  const others = (names: readonly string[]) => names.filter((other) => other !== name);
  return {
    ...choices,
    off: on ? others(choices.off) : [...others(choices.off), name].sort(),
    ...(choices.onlyOn ? { onlyOn: on ? [...others(choices.onlyOn), name].sort() : others(choices.onlyOn) } : {}),
  };
}

export function setSkillOff(botId: string, name: string, off: boolean): void {
  writeSkillChoices(botId, withSkillChoice(readSkillChoices(botId), name, !off));
}

export function startFocused(botId: string): void {
  writeSkillChoices(botId, { ...readSkillChoices(botId), onlyOn: [] });
}
