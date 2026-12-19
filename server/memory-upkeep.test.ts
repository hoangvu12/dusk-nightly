import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { botScope } from "./memory-library.ts";
import { createMemoryUpkeep, NO_DREAM_ENGINE, NO_TEXT_ENGINE, type UpkeepBot, type UpkeepEngine } from "./memory-upkeep.ts";
import { closeMessageDb } from "./message-db.ts";
import { listLearnedFacts, removeLearned } from "./profile-learned.ts";

describe("About me lines a bot learned", () => {
  beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));

  it("removes a learned line from About me and the list", () => {
    const line = "- 2026-09-25 · learned by Scout · Is vegetarian";
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(join(DATA_DIR, "profile-learned.json"), JSON.stringify({
      learned: [{ id: "f1", text: "Is vegetarian", line, botId: "b1", botName: "Scout", at: 1 }],
      removed: [],
    }));
    expect(listLearnedFacts().map((fact) => fact.text)).toEqual(["Is vegetarian"]);
    const removed = removeLearned("f1", `I run a studio.\n${line}`)!;
    expect(removed.aboutMe).toBe("I run a studio.");
    expect(listLearnedFacts()).toEqual([]);
    expect(removeLearned("f1", removed.aboutMe)).toBeNull();
  });
});

describe("the upkeep loop", () => {
  const BOT: UpkeepBot = { id: "bot-upkeep-test", name: "Scout", memoryUpkeep: true };
  let engine: UpkeepEngine | null;
  let busy: boolean;
  let clock: Date;

  const upkeep = () => createMemoryUpkeep({
    bots: () => [BOT],
    bot: (id) => (id === BOT.id ? BOT : undefined),
    engine: () => engine,
    busy: () => busy,
    conversations: () => [],
    updates: { scope: botScope, conversations: () => [], localMidnightMs: () => 0 },
    tidyHour: () => 3,
    now: () => clock,
  });

  beforeEach(() => {
    closeMessageDb();
    rmSync(DATA_DIR, { recursive: true, force: true });
    busy = false;
    BOT.memoryUpkeep = undefined;
    clock = new Date(2026, 8, 25, 10, 0);
    engine = null;
  });

  it("forgets a deleted bot's status", async () => {
    const loop = upkeep();
    await loop.updates(BOT.id);
    expect(loop.status(BOT.id).lastUpdates).toBeDefined();
    loop.forgetBot(BOT.id);
    expect(loop.status(BOT.id).lastUpdates).toBeUndefined();
  });

  it("says so when the engine has no text call", async () => {
    const loop = upkeep();
    expect((await loop.updates(BOT.id)).note).toBe(NO_TEXT_ENGINE);
    expect((await loop.dream(BOT.id)).note).toBe(NO_DREAM_ENGINE);
    expect(loop.status(BOT.id)).toMatchObject({ lastDream: { note: NO_DREAM_ENGINE }, modelSteps: false });
  });

  it("reads nothing while upkeep is off", async () => {
    BOT.memoryUpkeep = false;
    const loop = upkeep();
    await loop.updates(BOT.id);
    await loop.dream(BOT.id);
    expect(loop.status(BOT.id)).toEqual({ modelSteps: false });
  });

  it("runs the overnight updates once a day after the hour, never while the bot is busy", async () => {
    const loop = upkeep();
    clock = new Date(2026, 8, 25, 2, 0);
    await loop.tick();
    expect(loop.status(BOT.id).lastUpdates).toBeUndefined();
    clock = new Date(2026, 8, 25, 4, 0);
    busy = true;
    await loop.tick();
    expect(loop.status(BOT.id).lastUpdates).toBeUndefined();
    busy = false;
    await loop.tick();
    const first = loop.status(BOT.id).lastUpdates?.at;
    expect(first).toBe(clock.getTime());
    clock = new Date(2026, 8, 25, 23, 0);
    await loop.tick();
    expect(loop.status(BOT.id).lastUpdates?.at).toBe(first);
    clock = new Date(2026, 8, 26, 9, 0);
    await loop.tick();
    expect(loop.status(BOT.id).lastUpdates?.at).toBe(clock.getTime());
  });
});
