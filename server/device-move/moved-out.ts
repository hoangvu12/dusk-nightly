import { join } from "node:path";
import { z } from "zod";

import { readSavedStateOrEmpty, writeFileAtomic } from "../atomic.ts";
import type { BotRecord, Store } from "../store.ts";

const entrySchema = z.object({ name: z.string(), to: z.string().min(1), at: z.number(), held: z.array(z.string()) });
export type MovedOut = z.infer<typeof entrySchema> & { botId: string };

export function movedOutEntries(dataDir: string) {
  const file = join(dataDir, "moved-out.json");
  const entries: Record<string, z.infer<typeof entrySchema>> = readSavedStateOrEmpty(file, z.record(z.string(), entrySchema), {});
  const save = () => writeFileAtomic(file, `${JSON.stringify(entries)}\n`, { mode: 0o600 });
  return {
    get: (botId: string): MovedOut | null => (entries[botId] ? { botId, ...entries[botId] } : null),
    bot: (botId: string) => (entries[botId] ? { id: botId, name: entries[botId].name, moved: true } : null),
    add({ botId, ...entry }: MovedOut): void {
      entries[botId] = entry;
      save();
    },
    remove(botId: string): void {
      if (!entries[botId]) return;
      delete entries[botId];
      save();
    },
  };
}

export type MovedOutEntries = ReturnType<typeof movedOutEntries>;

export const livesOn = (entry: Pick<MovedOut, "name">, device: string): string => `${entry.name} lives on ${device} now.`;

export interface LeaveDeps {
  store: Pick<Store, "patchBot" | "deleteBot">;
  movedOut: MovedOutEntries;
}

export function leaveForGood(deps: LeaveDeps, bot: BotRecord, to: string, at: number): void {
  const held = (bot.movedTo?.held ?? []).filter((key) => !key.startsWith("routine:"));
  deps.movedOut.add({ botId: bot.id, name: bot.name, to, at, held });
  if (bot.defaultBot) deps.store.patchBot(bot.id, { defaultBot: undefined, chiefOfStaff: undefined });
  deps.store.deleteBot(bot.id);
}
