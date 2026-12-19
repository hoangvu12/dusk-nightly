import { api } from "@/state/store";
import type { DigestView, LibraryFactView, LibraryImportReport, LibraryView } from "../../shared/memory-library";

export type { DigestView, LibraryFactView, LibraryImportReport, LibraryView };

export type WritableFactType = "behavior" | "world" | "workstream" | "user_profile";
export type WorldKind = "person" | "place" | "organization";
export type DigestPeriod = DigestView["period"];

export interface NewFact {
  type: WritableFactType;
  fact: string;
  meta?: { kind?: WorldKind; name?: string };
}

const library = (botId: string) => `/api/bots/${encodeURIComponent(botId)}/library`;
const post = { method: "POST" } as const;

export const fetchLibrary = (botId: string) => api<LibraryView>(library(botId));

export const searchLibrary = (botId: string, query: string) =>
  api<{ facts: LibraryFactView[] }>(`${library(botId)}/search?${new URLSearchParams({ query, limit: "50" })}`);

export const saveFact = (botId: string, fact: NewFact) =>
  api<{ status: "saved" | "known" }>(`${library(botId)}/facts`, { ...post, body: JSON.stringify(fact) });

export const forgetFact = (botId: string, id: string) =>
  api<{ fact: LibraryFactView }>(`${library(botId)}/facts/${encodeURIComponent(id)}`, { method: "DELETE" });

export const keepFact = (botId: string, id: string) =>
  api<{ fact: LibraryFactView }>(`${library(botId)}/facts/${encodeURIComponent(id)}/keep`, post);

export const fetchDigests = (botId: string, period: DigestPeriod) =>
  api<{ digests: DigestView[] }>(`${library(botId)}/digests?period=${period}`);

export const rollBackLibrary = (botId: string) => api(`${library(botId)}/rollback`, post);

export const importLibrary = (botId: string) => api(`${library(botId)}/import`, post);

export function refiled(fact: LibraryFactView): NewFact {
  const type = fact.type as WritableFactType;
  if (type === "world") return { type, fact: fact.text, meta: { kind: fact.kind as WorldKind, name: fact.name ?? "" } };
  if (type === "workstream") return { type, fact: fact.text, meta: { name: fact.name ?? "" } };
  return { type, fact: fact.text };
}

export type LibraryGroupId = "rules" | "about" | "people" | "places" | "organizations" | "workstreams" | "earlier" | "journal";

export interface LibraryGroup {
  id: LibraryGroupId;
  facts: LibraryFactView[];
  everyTurn: boolean;
  readOnly: boolean;
}

const WORLD_GROUP: Record<string, LibraryGroupId> = { person: "people", place: "places", organization: "organizations" };

function groupOf(fact: LibraryFactView): LibraryGroupId | null {
  switch (fact.type) {
    case "behavior": return "rules";
    case "world": return WORLD_GROUP[fact.kind ?? ""] ?? null;
    case "workstream": return "workstreams";
    case "profile": return "earlier";
    case "journal": return "journal";
    default: return null;
  }
}

const ORDER: readonly LibraryGroupId[] = ["rules", "about", "people", "places", "organizations", "workstreams", "earlier", "journal"];

const byNameThenDate = (a: LibraryFactView, b: LibraryFactView) =>
  (a.name ?? "").localeCompare(b.name ?? "", undefined, { sensitivity: "base" }) || a.learnedAt - b.learnedAt;

export function libraryGroups(view: Pick<LibraryView, "facts" | "shared">): LibraryGroup[] {
  const buckets = new Map<LibraryGroupId, LibraryFactView[]>([["about", view.shared.filter((fact) => fact.state === "live")]]);
  for (const fact of view.facts) {
    const id = fact.state === "live" ? groupOf(fact) : null;
    if (id) buckets.set(id, [...buckets.get(id) ?? [], fact]);
  }
  return ORDER.flatMap((id) => {
    const facts = [...buckets.get(id) ?? []].sort(byNameThenDate);
    return facts.length ? [{ id, facts, everyTurn: id === "rules" || id === "about", readOnly: id === "earlier" || id === "journal" }] : [];
  });
}
