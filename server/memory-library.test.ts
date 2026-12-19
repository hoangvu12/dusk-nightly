import { rmSync } from "node:fs";
import { beforeEach, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { botScope, factsIn, forgetExact, insertFact, personForgets, recallFacts, restoreFact, userScope } from "./memory-library.ts";
import { closeMessageDb } from "./message-db.ts";

beforeEach(() => {
  closeMessageDb();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const scout = { id: "scout", name: "Scout" };
const mine = botScope("scout");
const theirs = botScope("quill");

it("keeps one file per named person, and a namesake in another bot's library apart", () => {
  insertFact(mine, { type: "world", meta: { kind: "person", name: "Mira Rao" }, text: "Mira Rao is the owner's editor", writer: scout });
  insertFact(mine, { type: "world", meta: { kind: "person", name: "mira  rao" }, text: "Mira Rao lives in Pune", writer: scout });
  insertFact(theirs, { type: "world", meta: { kind: "person", name: "Mira Rao" }, text: "Mira Rao is a climbing partner", writer: { id: "quill", name: "Quill" } });

  const opened = recallFacts([mine], { path: "/bot/person/mira-rao" });
  expect("facts" in opened && opened.facts.map((fact) => fact.text)).toEqual(["Mira Rao is the owner's editor", "Mira Rao lives in Pune"]);
  const found = recallFacts([mine], { query: "Rao climbing" });
  expect("facts" in found && found.facts.map((fact) => fact.text)).not.toContain("Mira Rao is a climbing partner");
});

it("gives a different kind with the same name its own path instead of merging", () => {
  insertFact(mine, { type: "world", meta: { kind: "person", name: "Jordan" }, text: "Jordan is the owner's nephew", writer: scout });
  insertFact(mine, { type: "world", meta: { kind: "place", name: "Jordan" }, text: "Jordan is where the owner hikes each spring", writer: scout });
  expect(factsIn([mine]).map((fact) => fact.path).sort()).toEqual(["/bot/person/jordan", "/bot/place/jordan"]);
});

it("finds a fact by a word in its path alone, and falls back to a literal match when no word does", () => {
  insertFact(mine, { type: "workstream", meta: { name: "Atlas launch" }, text: "Goal: ship v2 by March", writer: scout });
  insertFact(mine, { type: "behavior", meta: {}, text: "Use the code QX-7 in invoice subjects", writer: scout });
  const byPath = recallFacts([mine], { query: "workstream" });
  expect("facts" in byPath && [byPath.mode, byPath.facts.map((fact) => fact.text)]).toEqual(["words", ["Goal: ship v2 by March"]]);
  const literal = recallFacts([mine], { query: "voice subj" });
  expect("facts" in literal && [literal.mode, literal.facts.map((fact) => fact.text)]).toEqual(["substring", ["Use the code QX-7 in invoice subjects"]]);
});

it("opens a whole file past the query limit, keeps the limit for queries, and filters by folder", () => {
  for (let n = 0; n < 60; n++) insertFact(mine, { type: "world", meta: { kind: "organization", name: "Acme" }, text: `Acme fact number ${n}`, writer: scout, learnedAt: 1_000 + n });
  insertFact(mine, { type: "world", meta: { kind: "person", name: "Acme Smith" }, text: "Acme Smith is a cousin", writer: scout });
  const whole = recallFacts([mine], { path: "/bot/organization/acme" });
  expect("facts" in whole && whole.facts.length).toBe(60);
  const capped = recallFacts([mine], { query: "acme" });
  expect("facts" in capped && capped.facts.length).toBe(20);
  const people = recallFacts([mine], { query: "acme", within: "/bot/person" });
  expect("facts" in people && people.facts.map((fact) => fact.text)).toEqual(["Acme Smith is a cousin"]);
  expect(recallFacts([mine], { query: "acme", limit: 51 })).toHaveProperty("error");
  expect(recallFacts([mine], { query: "acme", path: "/bot/organization/acme" })).toHaveProperty("error");
});

it("saves the same words once, and forgets only the exact recorded text", () => {
  const meta = { kind: "person" as const, name: "Sally Kim" };
  expect(insertFact(mine, { type: "world", meta, text: "Sally Kim is the owner's dentist", writer: scout }).status).toBe("saved");
  expect(insertFact(mine, { type: "world", meta, text: "sally kim is the  owner's dentist", writer: scout }).status).toBe("known");
  expect(forgetExact(mine, "world", meta, "Sally Kim is a dentist", null).status).toBe("missing");
  expect(forgetExact(mine, "world", meta, "Sally Kim is the owner's dentist", null)).toEqual({ status: "forgotten", path: "/bot/person/sally-kim" });
  expect(factsIn([mine])).toEqual([]);
});

it("lets an assistant forget only its own lines of the shared profile", () => {
  const shared = userScope("about");
  insertFact(shared, { type: "user_profile", meta: {}, text: "Lives in Lisbon", writer: { id: "quill", name: "Quill" } });
  expect(forgetExact(shared, "user_profile", {}, "Lives in Lisbon", "scout")).toEqual({ status: "foreign", writerName: "Quill" });
  expect(forgetExact(shared, "user_profile", {}, "Lives in Lisbon", "quill").status).toBe("forgotten");
});

it("puts a removed shared-profile line back with the assistant that saved it and its date", () => {
  const shared = userScope("about");
  insertFact(shared, { type: "user_profile", meta: {}, text: "Lives in Lisbon", writer: { id: "quill", name: "Quill" }, learnedAt: Date.UTC(2026, 4, 1) });
  const removed = personForgets([shared], factsIn([shared])[0]!.id)!;
  expect(factsIn([shared])).toEqual([]);
  restoreFact(removed);
  expect(factsIn([shared]).map((fact) => [fact.text, fact.writer, fact.writerName, fact.learnedAt])).toEqual([["Lives in Lisbon", "quill", "Quill", Date.UTC(2026, 4, 1)]]);
  expect(forgetExact(shared, "user_profile", {}, "Lives in Lisbon", "scout").status).toBe("foreign");
});
