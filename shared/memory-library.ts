import { z } from "zod";

/** One saved fact as the memory panel shows it. */
export interface LibraryFactView {
  id: string;
  /** Its file in the library, like /bot/person/sally-kim or /user/profile. */
  path: string;
  /** world, user_profile, behavior or workstream; profile and journal hold read-only notes from before the library. */
  type: string;
  /** For world: person, place or organization. */
  kind: string | null;
  name: string | null;
  text: string;
  learnedAt: number;
  /** In the shared profile: the assistant that saved it; null when the person did. */
  writerName: string | null;
  /** live; history (a past value kept for the record); quarantine (waiting for the person's review). */
  state: "live" | "history" | "quarantine";
}

export interface LibraryImportReport {
  inputs: number;
  mapped: number;
  history: number;
  quarantined: number;
  skipped: number;
  duplicates: number;
  importedAt?: number;
}

/** GET /api/bots/:id/library */
export interface LibraryView {
  facts: LibraryFactView[];
  /** The person's shared profile, which all of their assistants read. */
  shared: LibraryFactView[];
  /** Lines the import held back (contact details, instruction-like text, unconfirmed notes) for the person to keep or remove. */
  review: LibraryFactView[];
  imported: LibraryImportReport | null;
  /** The person moved this bot's memory back to the old files; POST .../library/import brings it in again. */
  rolledBack: boolean;
}

/** One overnight update: what got done in a day, week or month, each line with the conversation it came from. */
export interface DigestView {
  period: "day" | "week" | "month";
  start: string;
  end: string;
  spans: Array<{ text: string; threadId?: string; messageId?: string }>;
  writtenAt: number;
}

/** One fact as a move or a team backup carries it, without its id, file or scope on the side it came from. */
export const carriedFactSchema = z.object({
  type: z.enum(["world", "user_profile", "behavior", "workstream", "profile", "journal"]),
  kind: z.enum(["person", "place", "organization"]).nullable(),
  name: z.string().max(300).nullable(),
  text: z.string().min(1).max(4_000),
  learnedAt: z.number().finite(),
  writer: z.string().max(200).nullable(),
  writerName: z.string().max(200).nullable(),
  messageId: z.string().max(200).nullable(),
  state: z.enum(["live", "history", "quarantine"]),
});
export type CarriedFact = z.infer<typeof carriedFactSchema>;
