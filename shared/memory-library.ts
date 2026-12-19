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
