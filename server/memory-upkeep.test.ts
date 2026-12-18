import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { flushMemoryJournal, readMemoryJournal } from "./memory-journal.ts";
import { applyTidy, contradictionBudget, contradictionCandidates, parseContradictions, planTidy } from "./memory-tidy.ts";
import { createMemoryUpkeep, NO_TEXT_ENGINE, type UpkeepBot, type UpkeepEngine } from "./memory-upkeep.ts";
import { closeMessageDb } from "./message-db.ts";
import { aboutMeLine, appendAboutMe, commitLearned, listLearnedFacts, planLearned, removeLearned } from "./profile-learned.ts";
import { ensureWorkspace, readMemoryTopic, workspaceDir, writeMemoryFile, writeMemoryTopic, WORKSPACES_DIR } from "./workspace.ts";

const TODAY = "2026-09-25";

describe("tidy plan", () => {
  const notebook = [
    "# Memory",
    "- 2026-09-01 · Exams this weekend · until 2026-09-07",
    "- 2026-09-02 · Balance is -10",
    "- 2026-09-03 · Balance is 10",
    "- 2026-09-04 · Prefers short replies",
    "- 2026-09-20 · Prefers short replies.",
    "- 2026-09-05 · ~~Lives in Pune~~ · superseded 2026-09-06",
    "hand-written note, never touched",
  ].join("\n");

  it("archives expired entries and merges exact duplicates, keeping signed values apart", () => {
    const plan = planTidy(notebook, TODAY);
    expect(plan.expired.map((e) => e.body)).toEqual(["Exams this weekend"]);
    expect(plan.duplicates.map((e) => e.date)).toEqual(["2026-09-04"]);
    const { text, archived } = applyTidy(notebook, plan, TODAY);
    expect(text).toContain("Balance is -10");
    expect(text).toContain("Balance is 10");
    expect(text).toContain("- 2026-09-20 · Prefers short replies.");
    expect(text).not.toContain("2026-09-04");
    expect(text).toContain("hand-written note, never touched");
    expect(text).toContain("~~Lives in Pune~~");
    expect(archived).toEqual(["- 2026-09-01 · Exams this weekend · until 2026-09-07 · expired 2026-09-25"]);
  });

  it("changes no contradiction at all below five entries, and at most a fifth above", () => {
    expect(contradictionBudget(1)).toBe(0);
    expect(contradictionBudget(4)).toBe(0);
    expect(contradictionBudget(5)).toBe(1);
    expect(contradictionBudget(12)).toBe(2);
    const small = "- 2026-09-02 · Balance is -10\n- 2026-09-03 · Balance is 10\n";
    const plan = planTidy(small, TODAY, [{ a: 0, b: 1, keep: "b" }]);
    expect(plan.superseded).toEqual([]);
    expect(plan.deferred).toBe(1);
  });

  it("strikes the loser of a contradiction with a date, never deletes it", () => {
    const text = ["- 2026-09-01 · Office is in Pune", "- 2026-09-02 · Likes tea", "- 2026-09-03 · Has a dog", "- 2026-09-04 · Drives a Honda", "- 2026-09-10 · Office is in Mumbai"].join("\n");
    const candidates = contradictionCandidates(text, TODAY);
    expect(candidates).toHaveLength(5);
    const plan = planTidy(text, TODAY, parseContradictions('{"pairs":[{"a":0,"b":4,"keep":"b"},{"a":1,"b":2,"keep":"a"}]}', candidates.length));
    expect(plan.superseded).toHaveLength(1);
    expect(plan.deferred).toBe(1);
    const next = applyTidy(text, plan, TODAY).text;
    expect(next.split("\n")[0]).toBe("- 2026-09-01 · ~~Office is in Pune~~ · superseded 2026-09-25");
    expect(next).toContain("Office is in Mumbai");
  });

  it("strikes a line that held two facts and writes no new line for the part still true", () => {
    const text = ["- 2026-09-01 · Lives in Pune and prefers short replies", "- 2026-09-02 · Likes tea", "- 2026-09-03 · Has a dog", "- 2026-09-04 · Drives a Honda", "- 2026-09-10 · Moved to Mumbai"].join("\n");
    const pairs = parseContradictions('{"pairs":[{"a":0,"b":4,"keep":"b","remainder":"Prefers short replies"}]}', 5);
    const next = applyTidy(text, planTidy(text, TODAY, pairs), TODAY).text.split("\n");
    expect(next).toEqual(["- 2026-09-01 · ~~Lives in Pune and prefers short replies~~ · superseded 2026-09-25", ...text.split("\n").slice(1)]);
  });

  it("ignores malformed or out-of-range contradiction answers", () => {
    expect(parseContradictions("nope", 3)).toEqual([]);
    expect(parseContradictions('{"pairs":[{"a":0,"b":0,"keep":"a"},{"a":0,"b":9,"keep":"a"},{"a":1,"b":2,"keep":"x"},{"a":2,"b":1,"keep":"b"},{"a":1,"b":2,"keep":"a"}]}', 3)).toEqual([
      { a: 2, b: 1, keep: "b" },
    ]);
  });
});

describe("About me lines a bot saves", () => {
  beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));

  it("adds each new fact once, skips what About me says, and never re-adds a removed one", () => {
    const from = { botId: "b1", botName: "Scout" };
    const planned = planLearned(from, ["Is vegetarian", "Lives in Pune", "Is vegetarian"], "- 2026-09-01 · learned by Scout · Lives in Pune", TODAY);
    expect(planned.map((f) => f.line)).toEqual(["- 2026-09-25 · learned by Scout · Is vegetarian"]);
    commitLearned(planned);
    const aboutMe = appendAboutMe("I run a studio.", planned.map((f) => f.line))!;
    expect(planLearned(from, ["Is vegetarian"], aboutMe, TODAY)).toEqual([]);
    const removed = removeLearned(planned[0]!.id, aboutMe)!;
    expect(removed.aboutMe).toBe("I run a studio.");
    expect(listLearnedFacts()).toEqual([]);
    expect(planLearned(from, ["Is vegetarian"], removed.aboutMe, TODAY)).toEqual([]);
    expect(planLearned(from, ["api_key: sk-abcdefghijklmnopqrstuvwxyz123456"], "", TODAY)[0]?.text).not.toContain("sk-abcdefghijklmnop");
  });

  it("formats and bounds the About me line", () => {
    expect(aboutMeLine({ text: "Is vegetarian", botName: "Scout · Bot" }, TODAY)).toBe("- 2026-09-25 · learned by Scout - Bot · Is vegetarian");
    expect(appendAboutMe("I run a studio.\n\n", ["- x"])).toBe("I run a studio.\n- x");
    expect(appendAboutMe("", ["- x"])).toBe("- x");
    expect(appendAboutMe("x".repeat(24_000), ["- y"])).toBeNull();
  });
});

describe("the upkeep loop", () => {
  const BOT: UpkeepBot = { id: "bot-upkeep-test", name: "Scout", memoryUpkeep: true };
  let answers: string[];
  let prompts: string[];
  let engine: UpkeepEngine | null;
  let busy: boolean;
  let clock: Date;

  const upkeep = () => createMemoryUpkeep({
    bots: () => [BOT],
    bot: (id) => (id === BOT.id ? BOT : undefined),
    engine: () => engine,
    busy: () => busy,
    tidyHour: () => 3,
    now: () => clock,
  });

  beforeEach(() => {
    closeMessageDb();
    rmSync(DATA_DIR, { recursive: true, force: true });
    rmSync(WORKSPACES_DIR, { recursive: true, force: true });
    answers = [];
    prompts = [];
    busy = false;
    BOT.memoryUpkeep = undefined;
    clock = new Date(2026, 8, 25, 10, 0);
    engine = {
      generateText: async (prompt) => {
        prompts.push(prompt);
        return answers.shift() ?? "[]";
      },
    };
  });

  const memory = () => readFileSync(join(workspaceDir(BOT.id), "MEMORY.md"), "utf8");

  it("forgets a deleted bot's status", async () => {
    ensureWorkspace(BOT.id);
    const loop = upkeep();
    await loop.tidy(BOT.id);
    expect(loop.status(BOT.id).lastTidy).toBeDefined();
    loop.forgetBot(BOT.id);
    expect(loop.status(BOT.id).lastTidy).toBeUndefined();
  });

  it("tidies: archives the expired, merges duplicates, strikes a contradiction, all undoable rows", async () => {
    ensureWorkspace(BOT.id);
    writeMemoryFile(BOT.id, [
      "- 2026-09-01 · Exams this weekend · until 2026-09-07",
      "- 2026-09-02 · Office is in Pune",
      "- 2026-09-03 · Likes tea",
      "- 2026-09-04 · Likes tea",
      "- 2026-09-05 · Has a dog",
      "- 2026-09-06 · Drives a Honda",
      "- 2026-09-07 · Plays chess",
      "- 2026-09-20 · Office is in Mumbai",
      "",
    ].join("\n"));
    // candidates after expiry and dedupe: Pune[0], tea[1], dog[2], Honda[3], chess[4], Mumbai[5]
    answers.push('{"pairs":[{"a":0,"b":5,"keep":"b"}]}');
    const report = await upkeep().tidy(BOT.id);
    expect(report).toMatchObject({ expired: 1, duplicates: 1, superseded: 1, contradictionsChecked: true });
    expect(prompts[0]).toContain("[5] (2026-09-20) Office is in Mumbai");
    const text = memory();
    expect(text).not.toContain("Exams this weekend");
    expect(text).toContain("~~Office is in Pune~~ · superseded 2026-09-25");
    expect(text.match(/Likes tea/g)).toHaveLength(1);
    expect(readMemoryTopic(BOT.id, "archive.md")).toContain("Exams this weekend · until 2026-09-07 · expired 2026-09-25");
    await flushMemoryJournal(BOT.id);
    const rows = readMemoryJournal(BOT.id, 10);
    expect(rows.filter((row) => row.actor === "upkeep" && row.via === "tidy").map((row) => row.path)).toEqual(["MEMORY.md", "memory/archive.md"]);
    expect(rows[0]!.path).toBe("MEMORY.md");
  });

  it("does not tidy after upkeep is disabled during a model call", async () => {
    const original = ["Likes tea", "Likes tea", "Has a dog", "Drives a Honda", "Plays chess", "Works in Pune"].map((text) => `- 2026-09-25 · ${text}\n`).join("");
    writeMemoryFile(BOT.id, original);
    engine = { generateText: async () => {
      BOT.memoryUpkeep = false;
      return '{"pairs":[]}';
    } };
    await upkeep().tidy(BOT.id);
    expect(memory()).toBe(original);
  });

  it("makes every tidy write inside the host's writing hook, so a Cloud home can tell it from someone else's", async () => {
    ensureWorkspace(BOT.id);
    writeMemoryFile(BOT.id, "- 2026-09-01 · Exams this weekend · until 2026-09-07\n- 2026-09-02 · Likes tea\n- 2026-09-03 · Likes tea\n");
    writeMemoryTopic(BOT.id, "travel.md", "---\ntitle: travel\n---\n\n- 2026-09-01 · In Goa · until 2026-09-07\n- 2026-09-02 · Likes window seats\n");
    const files = () => {
      const dir = workspaceDir(BOT.id);
      const out = new Map<string, string>([["MEMORY.md", readFileSync(join(dir, "MEMORY.md"), "utf8")]]);
      for (const name of readdirSync(join(dir, "memory"))) if (name.endsWith(".md")) out.set(name, readFileSync(join(dir, "memory", name), "utf8"));
      return out;
    };
    const changed = (before: Map<string, string>, after: Map<string, string>) =>
      [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name));
    const inside = new Set<string>();
    const service = createMemoryUpkeep({
      bots: () => [BOT], bot: (id) => (id === BOT.id ? BOT : undefined), engine: () => engine, busy: () => false,
      tidyHour: () => 3, now: () => clock,
      writing: (_botId, write) => {
        const before = files();
        try { return write(); } finally { for (const name of changed(before, files())) inside.add(name); }
      },
    });
    const start = files();
    const report = await service.tidy(BOT.id);
    expect(report).toMatchObject({ expired: 2, duplicates: 1 });
    const all = changed(start, files());
    expect(all.sort()).toEqual(["MEMORY.md", "archive.md", "travel.md"]);
    for (const name of all) expect(inside, name).toContain(name);
  });

  it("tidies topic files too: expired lines to the archive, duplicates merged", async () => {
    ensureWorkspace(BOT.id);
    writeMemoryTopic(BOT.id, "travel.md", "---\ntitle: travel\n---\n\n- 2026-09-01 · In Goa · until 2026-09-07\n- 2026-09-02 · Likes window seats\n- 2026-09-03 · Likes window seats\n");
    const report = await upkeep().tidy(BOT.id);
    expect(report).toMatchObject({ expired: 1, duplicates: 1 });
    const travel = readMemoryTopic(BOT.id, "travel.md")!;
    expect(travel).not.toContain("In Goa");
    expect(travel.match(/window seats/g)).toHaveLength(1);
    expect(readMemoryTopic(BOT.id, "archive.md")).toContain("In Goa · until 2026-09-07 · expired 2026-09-25");
  });

  it("skips the model step on small notebooks and on engines without a text call", async () => {
    ensureWorkspace(BOT.id);
    writeMemoryFile(BOT.id, "- 2026-09-02 · Balance is -10\n- 2026-09-03 · Balance is 10\n");
    const report = await upkeep().tidy(BOT.id);
    expect(report.contradictionsChecked).toBe(false);
    expect(prompts).toEqual([]);
    expect(memory()).toContain("Balance is -10");
    expect(memory()).toContain("Balance is 10");
    engine = null;
    expect((await upkeep().tidy(BOT.id)).note).toBe(NO_TEXT_ENGINE);
  });

  it("runs the nightly tidy once a day after the hour, never while the bot is busy", async () => {
    ensureWorkspace(BOT.id);
    writeMemoryFile(BOT.id, "- 2026-09-01 · Trip · until 2026-09-02\n");
    const loop = upkeep();
    clock = new Date(2026, 8, 25, 2, 0);
    await loop.tick();
    expect(loop.status(BOT.id).lastTidy).toBeUndefined();
    clock = new Date(2026, 8, 25, 4, 0);
    busy = true;
    await loop.tick();
    expect(loop.status(BOT.id).lastTidy).toBeUndefined();
    busy = false;
    await loop.tick();
    expect(loop.status(BOT.id).lastTidy?.expired).toBe(1);
    const first = loop.status(BOT.id).lastTidy?.at;
    clock = new Date(2026, 8, 25, 23, 0);
    await loop.tick();
    expect(loop.status(BOT.id).lastTidy?.at).toBe(first);
    clock = new Date(2026, 8, 26, 9, 0);
    await loop.tick();
    expect(loop.status(BOT.id).lastTidy?.at).not.toBe(first);
  });
});
