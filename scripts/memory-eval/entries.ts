// What counts as current memory: About me's own lines, and the live facts of the library (history and lines held for
// review never load and are never recalled).
import type { LibraryFactView } from "../../shared/memory-library.ts";
import type { VaultContact } from "../../shared/vault-contacts.ts";

export interface Entry {
  source: string;
  text: string;
}

export function aboutMeEntries(text: string): Entry[] {
  return text.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#")).map((line) => ({ source: "about-me", text: line }));
}

/** Each bot's review queue also lists the shared profile's held lines: one copy of each. */
export const uniqueFacts = (facts: readonly LibraryFactView[]): LibraryFactView[] => [...new Map(facts.map((fact) => [fact.id, fact])).values()];

export const factEntries = (facts: readonly LibraryFactView[], source: string): Entry[] => facts.map((fact) => ({ source: `${source}:${fact.path}`, text: fact.text }));

export function contactsText(contacts: readonly VaultContact[]): string {
  return contacts.map((contact) => `- ${contact.name}${contact.relation ? ` (${contact.relation})` : ""}: ${[...contact.emails, ...contact.phones, ...contact.addresses].join("; ")}`).join("\n");
}

/** Facts stored more than once across every tier, after dates, sources and spacing: the same line kept twice. */
export function duplicateFacts(entries: ReadonlyArray<{ text: string }>): number {
  const fold = (text: string) => text.replace(/^\s*-\s*\d{4}-\d{2}-\d{2} · (?:learned by [^·]* · )?/, "").replace(/^\s*[-*]\s+/, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const seen = new Map<string, number>();
  for (const entry of entries) seen.set(fold(entry.text), (seen.get(fold(entry.text)) ?? 0) + 1);
  return [...seen.values()].reduce((sum, count) => sum + count - 1, 0);
}
