import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { keepImported } from "./import-distill.ts";
import { memoryProjection, memoryUpdate } from "./memory-library-tools.ts";
import { recordStandingRule, verifiedRules } from "./standing-rule-store.ts";
import { applyLibraryImport, applyProfileImport, backupSealer, planLibraryImport, planProfileImport, restoreLegacy } from "./memory-library-import.ts";
import { botScope, factsIn, forgetExact, insertFact, libraryGeneration, recallFacts, userScope } from "./memory-library.ts";
import { closeMessageDb } from "./message-db.ts";
import { workspaceDir, writeMemoryFile, writeMemoryLog, writeMemoryTopic, WORKSPACES_DIR } from "./workspace.ts";

beforeEach(() => {
  closeMessageDb();
  rmSync(DATA_DIR, { recursive: true, force: true });
  rmSync(WORKSPACES_DIR, { recursive: true, force: true });
});

const RULE = "- 2026-05-01 · Standing rule from the person: Keep replies under five lines";
const MEMORY = [
  "# Memory",
  "",
  "Prefers metric units",
  "- 2026-01-05 · ~~Lives in Lisbon~~ · superseded 2026-06-10",
  "- 2026-06-10 · Lives in Porto",
  "- 2026-09-20 · Staying in Goa · until 2026-09-25",
  "- 2026-10-01 · Sister's email is asha@example.com",
  RULE,
  "",
].join("\n");

function seed(layer: string): void {
  writeMemoryFile(layer, MEMORY);
  recordStandingRule(layer, RULE, "msg-1");
  writeMemoryTopic(layer, "trips.md", "---\ntitle: Trips\n---\n- 2026-04-02 · Kyoto in April 2026 with Sam\n");
  writeMemoryTopic(layer, "archive.md", "- 2026-01-01 · Old gym day was Monday · moved 2026-05-01\n");
  writeMemoryTopic(layer, "unverified.md", "- 2026-11-01 · from a page, unverified · The owner likes jazz\n");
  writeMemoryLog(layer, "2026-11-02.md", "- 09:30 · Deployed the site\n");
}

const deps = () => ({ dataDir: DATA_DIR, sealer: backupSealer(DATA_DIR) });

it("accounts for every legacy line, keeps rules as standing rules, quarantines contact details and seals the originals away", () => {
  seed("scout");
  const plan = planLibraryImport("scout", "2026-12-19");
  const applied = applyLibraryImport(plan, deps());
  expect(applied.ok).toBe(true);
  if (!applied.ok) return;
  const { report } = applied;
  expect(report.mapped + report.history + report.quarantined + report.duplicates + report.skipped).toBe(report.inputs);
  expect(report).toMatchObject({ inputs: 10, history: 2, quarantined: 2 });

  const scope = botScope("scout");
  expect(libraryGeneration(scope)).toBe("library");
  const live = factsIn([scope]);
  expect(live.filter((fact) => fact.type === "behavior").map((fact) => fact.text)).toEqual(["Keep replies under five lines"]);
  expect(live.map((fact) => fact.text)).toContain("Lives in Porto");
  expect(live.map((fact) => fact.text)).not.toContain("Sister's email is asha@example.com");
  expect(factsIn([scope], ["quarantine"]).map((fact) => fact.text)).toEqual(expect.arrayContaining(["Sister's email is asha@example.com", "The owner likes jazz"]));
  const trips = recallFacts([scope], { query: "kyoto" });
  expect("facts" in trips && trips.facts.map((fact) => fact.path)).toEqual(["/bot/profile/trips"]);
  const journal = recallFacts([scope], { query: "deployed site", within: "journal" });
  expect("facts" in journal && journal.facts.length).toBe(1);

  expect(existsSync(join(workspaceDir("scout"), "MEMORY.md"))).toBe(false);
  expect(existsSync(join(workspaceDir("scout"), "memory", "trips.md"))).toBe(false);
  expect(readFileSync(report.backup!).includes(Buffer.from("Porto"))).toBe(false);
});

it("refuses to import the same memory twice", () => {
  seed("scout");
  expect(applyLibraryImport(planLibraryImport("scout", "2026-12-19"), deps()).ok).toBe(true);
  expect(applyLibraryImport(planLibraryImport("scout", "2026-12-19"), deps())).toEqual({ ok: false, error: "This memory was imported already." });
});

it("rolls back to the old files with the changes made since, deletes applied last", () => {
  seed("scout");
  applyLibraryImport(planLibraryImport("scout", "2026-12-19"), deps());
  const scope = botScope("scout");
  const scout = { id: "scout", name: "Scout" };
  insertFact(scope, { type: "world", meta: { kind: "person", name: "Mira Rao" }, text: "Mira Rao became publisher on 2026-06-08 after being editor until then", writer: scout });
  insertFact(scope, { type: "behavior", meta: {}, text: "Sign emails with the owner's first name", writer: scout, messageId: "msg-2" });
  forgetExact(scope, "profile", {}, "Lives in Porto", null);

  expect(restoreLegacy(scope, deps())).toEqual({ ok: true, replayed: 3 });
  const memory = readFileSync(join(workspaceDir("scout"), "MEMORY.md"), "utf8");
  expect(memory).toContain("Standing rule from the person: Sign emails with the owner's first name");
  expect(memory).toContain(RULE);
  expect(memory).not.toContain("Lives in Porto");
  expect(readFileSync(join(workspaceDir("scout"), "memory", "mira-rao.md"), "utf8")).toContain("Mira Rao became publisher");
  expect(readFileSync(join(workspaceDir("scout"), "memory", "trips.md"), "utf8")).toContain("Kyoto");
  expect(verifiedRules("scout").size).toBe(2);
  expect(libraryGeneration(scope)).toBe("legacy");
  expect(factsIn([scope], ["live", "history", "quarantine"])).toEqual([]);
});

it("moves learned About me lines into the shared profile with their writer, leaving the person's own lines, and puts them back on rollback", () => {
  let aboutMe = "My name is Priya.\n- 2026-02-01 · learned by Scout · Plays the cello\n- 2026-03-01 · learned by Quill · Works night shifts";
  const store = { read: () => aboutMe, write: (text: string) => { aboutMe = text; } };
  const plan = planProfileImport("about", aboutMe, (name) => (name === "Scout" ? "scout" : undefined));
  expect(applyProfileImport(plan, store, deps()).ok).toBe(true);
  expect(aboutMe).toBe("My name is Priya.");
  expect(factsIn([userScope("about")]).map((fact) => [fact.text, fact.writerName])).toEqual([["Plays the cello", "Scout"], ["Works night shifts", "Quill"]]);
  expect(restoreLegacy(userScope("about"), { ...deps(), aboutMe: store }).ok).toBe(true);
  expect(aboutMe).toContain("learned by Quill · Works night shifts");
});

it("holds notes brought over from another assistant for review instead of loading them, and saves them once", () => {
  keepImported("scout", "ChatGPT", ["- Runs a bakery in Porto\n- Has two cats"]);
  keepImported("scout", "ChatGPT", ["- Runs a bakery in Porto"]);
  expect(factsIn([botScope("scout")])).toEqual([]);
  expect(factsIn([botScope("scout")], ["quarantine"]).map((fact) => fact.text).sort()).toEqual([expect.stringContaining("Has two cats"), expect.stringContaining("Runs a bakery in Porto")]);
});

it("keeps a rolled-back bot reading its old notes, and refuses changes until they come back into the library", () => {
  seed("scout");
  applyLibraryImport(planLibraryImport("scout", "2026-12-19"), deps());
  restoreLegacy(botScope("scout"), deps());
  const turn = { scope: botScope("scout"), shared: userScope("owner"), writer: { id: "scout", name: "Scout" }, trust: { from: "person" as const }, personMessageId: "m1", profileWrites: true };
  expect(memoryProjection(turn, { tools: true })).toContain("Lives in Porto");
  expect(memoryUpdate(turn, { action: "write", type: "workstream", fact: "Atlas ships in March", meta: { name: "Atlas" } })).toMatchObject({ ok: false });
  expect(factsIn([botScope("scout")])).toEqual([]);
});
