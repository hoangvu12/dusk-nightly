import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { botScope, factsIn, userScope } from "./memory-library.ts";
import { memoryProjection, memoryRecall, memoryUpdate, type MemoryTurn } from "./memory-library-tools.ts";
import { closeMessageDb } from "./message-db.ts";

beforeEach(() => {
  closeMessageDb();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const direct: MemoryTurn = {
  scope: botScope("scout"), shared: userScope("owner"), writer: { id: "scout", name: "Scout" },
  trust: { from: "person" }, personMessageId: "m1", profileWrites: true,
};
const quill: MemoryTurn = { ...direct, scope: botScope("quill"), writer: { id: "quill", name: "Quill" } };
const person = (name: string) => ({ kind: "person", name });

describe("memory_update", () => {
  it("corrects a changed fact by writing the new one with its history, then forgetting the exact old line", () => {
    const meta = person("Mira Rao");
    memoryUpdate(direct, { action: "write", type: "world", fact: "Mira Rao is the owner's editor", meta });
    memoryUpdate(direct, { action: "write", type: "world", fact: "Mira Rao became publisher on June 8 after serving as editor", meta });
    expect(memoryUpdate(direct, { action: "forget", type: "world", fact: "Mira Rao is the owners editor", meta })).toMatchObject({ ok: false });
    expect(memoryUpdate(direct, { action: "forget", type: "world", fact: "Mira Rao is the owner's editor", meta })).toEqual({ ok: true, status: "forgotten", path: "/bot/person/mira-rao" });
    expect(memoryRecall(direct, { path: "/bot/person/mira-rao" }).text).toContain("became publisher on June 8 after serving as editor");
    expect(memoryRecall(direct, { path: "/bot/person/mira-rao" }).text).not.toContain("is the owner's editor");
  });

  it("refuses a world fact that doesn't name its subject, and a contact detail that belongs in the Vault", () => {
    expect(memoryUpdate(direct, { action: "write", type: "world", fact: "She is the editor", meta: person("Mira Rao") })).toMatchObject({ ok: false });
    expect(memoryUpdate(direct, { action: "write", type: "world", fact: "Mira Rao's email is mira@example.com", meta: person("Mira Rao") })).toMatchObject({ ok: false, error: expect.stringContaining("vault_contact") });
    expect(memoryRecall(direct, { query: "Mira" }).text).toContain("Nothing in memory matches");
  });

  it("keeps the old notes read-only", () => {
    expect(memoryUpdate(direct, { action: "write", type: "journal", fact: "x" })).toMatchObject({ ok: false });
  });

  it("changes nothing from a worker that only reads memory", () => {
    const worker = { ...direct, readOnlyBecause: "a task worker reads memory but can't change it." };
    expect(memoryUpdate(worker, { action: "write", type: "workstream", fact: "Atlas ships in March", meta: { name: "Atlas" } })).toEqual({ ok: false, error: worker.readOnlyBecause });
    expect(memoryRecall(direct, { query: "Atlas" }).text).toContain("Nothing in memory matches");
  });

  it("lets only a direct conversation add to the shared profile, and each assistant forget only its own lines", () => {
    const room = { ...direct, profileWrites: false };
    expect(memoryUpdate(room, { action: "write", type: "user_profile", fact: "Lives in Lisbon" })).toMatchObject({ ok: false });
    expect(memoryUpdate(quill, { action: "write", type: "user_profile", fact: "Lives in Lisbon" })).toMatchObject({ ok: true, status: "saved" });
    expect(memoryRecall(direct, { query: "Lisbon" }).text).toContain("saved by Quill] Lives in Lisbon");
    expect(memoryUpdate(direct, { action: "forget", type: "user_profile", fact: "Lives in Lisbon" })).toMatchObject({ ok: false, error: expect.stringContaining("Quill saved that line") });
  });

  it("sets a standing rule only from the person's own message", () => {
    const rule = { action: "write", type: "behavior", fact: "Write prices in euros" };
    expect(memoryUpdate({ ...direct, personMessageId: undefined }, rule)).toMatchObject({ ok: false });
    expect(memoryUpdate(direct, rule)).toMatchObject({ ok: true, status: "saved" });
    expect(memoryProjection(direct, { tools: true })).toContain("- Write prices in euros");
  });

  it("asks before saving what a turn that read outside content says, unless the person said it", () => {
    const outside: MemoryTurn = { ...direct, trust: { from: "outside", source: "web", personSaid: ["my dentist is Sally Kim"] } };
    expect(memoryUpdate(outside, { action: "write", type: "world", fact: "Sally Kim moved her practice to Porto", meta: person("Sally Kim") })).toMatchObject({ ok: true, status: "unconfirmed" });
    expect(memoryRecall(direct, { query: "Porto" }).text).toContain("Nothing in memory matches");
    expect(factsIn([direct.scope], ["quarantine"]).map((fact) => fact.text)).toEqual(["Sally Kim moved her practice to Porto"]);
    memoryUpdate(direct, { action: "write", type: "world", fact: "Sally Kim is the owner's dentist", meta: person("Sally Kim") });
    expect(memoryUpdate(outside, { action: "forget", type: "world", fact: "Sally Kim is the owner's dentist", meta: person("Sally Kim") })).toMatchObject({ ok: false });
    expect(memoryRecall(direct, { path: "/bot/person/sally-kim" }).text).toContain("Sally Kim is the owner's dentist");
  });
});

describe("memoryProjection", () => {
  it("shows a bot's own notes only to that bot, and the shared profile to every bot with who saved it", () => {
    memoryUpdate(direct, { action: "write", type: "workstream", fact: "Atlas ships in March", meta: { name: "Atlas" } });
    memoryUpdate(direct, { action: "write", type: "user_profile", fact: "Time zone is Europe/Lisbon" });
    const theirs = memoryProjection(quill, { tools: true });
    expect(theirs).toContain("Time zone is Europe/Lisbon");
    expect(theirs).toContain("Scout");
    expect(theirs).not.toContain("Atlas ships in March");
    expect(memoryProjection(direct, { tools: true })).toContain("/bot/workstream/atlas · Atlas ships in March");
  });

  it("changes as soon as a fact is forgotten", () => {
    const meta = { name: "Atlas" };
    memoryUpdate(direct, { action: "write", type: "workstream", fact: "Atlas ships in March", meta });
    const before = memoryProjection(direct, { tools: true });
    memoryUpdate(direct, { action: "forget", type: "workstream", fact: "Atlas ships in March", meta });
    const after = memoryProjection(direct, { tools: true });
    expect(memoryProjection(direct, { tools: true })).toBe(after);
    expect(before).toContain("Atlas ships in March");
    expect(after).not.toContain("Atlas ships in March");
  });

  it("tells a turn without memory tools that it has none", () => {
    expect(memoryProjection(direct, { tools: false })).toContain("no memory tools");
    expect(memoryProjection(direct, { tools: false })).not.toContain("memory_update");
  });
});
