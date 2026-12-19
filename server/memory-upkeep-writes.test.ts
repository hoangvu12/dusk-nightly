import { readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_DIR } from "./config.ts";
import { botScope } from "./memory-library.ts";
import { NO_TEXT_ENGINE, createMemoryUpkeep, type UpkeepBot } from "./memory-upkeep.ts";

// Counts every atomic write the upkeep makes, without changing how any of them lands on disk.
const written = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock("./atomic.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./atomic.ts")>();
  return {
    ...actual,
    writeFileAtomic: (path: string, data: string | Uint8Array, options?: { mode?: number; durable?: boolean }) => {
      written.paths.push(path);
      return actual.writeFileAtomic(path, data, options);
    },
  };
});

const BOT_COUNT = 24;
const TODAY_AT = new Date(2026, 8, 25, 10, 0, 0);
const BOTS: UpkeepBot[] = Array.from({ length: BOT_COUNT }, (_, i) => ({
  id: `counted-${String(i + 1).padStart(2, "0")}`,
  name: `Bot ${i + 1}`,
}));
// By file name, so a Windows path (backslashes) counts the same as any other.
const writesTo = (name: string) => written.paths.filter((path) => basename(path) === name).length;
const state = () => JSON.parse(readFileSync(join(DATA_DIR, "memory-upkeep.json"), "utf8")) as {
  bots: Record<string, { lastUpdates?: { at: number; written: number; note?: string } }>;
};

function loopWith() {
  return createMemoryUpkeep({
    bots: () => BOTS,
    bot: (id) => BOTS.find((bot) => bot.id === id),
    engine: () => null,
    busy: () => false,
    updates: { scope: botScope, conversations: () => [], localMidnightMs: () => 0 },
    tidyHour: () => 0,
    now: () => TODAY_AT,
  });
}

describe("upkeep state writes", () => {
  beforeEach(() => {
    rmSync(DATA_DIR, { recursive: true, force: true });
    written.paths.length = 0;
  });

  it("writes memory-upkeep.json once for a tick that reports on every bot", async () => {
    const loop = loopWith();
    await loop.tick();
    await loop.idle();

    expect(writesTo("memory-upkeep.json")).toBe(1);
    const saved = state();
    expect(Object.keys(saved.bots).sort()).toEqual(BOTS.map((bot) => bot.id).sort());
    for (const bot of BOTS) expect(saved.bots[bot.id]?.lastUpdates).toEqual({ at: TODAY_AT.getTime(), written: 0, note: NO_TEXT_ENGINE });
  });

  it("writes nothing at all on a later tick with no work to do", async () => {
    const loop = loopWith();
    await loop.tick();
    await loop.idle();
    written.paths.length = 0;
    await loop.tick();
    await loop.idle();
    expect(written.paths).toEqual([]);
  });

  it("still saves a report made outside a tick right away", async () => {
    const loop = loopWith();
    const report = await loop.updates(BOTS[1]!.id);
    expect(report.note).toBe(NO_TEXT_ENGINE);
    expect(writesTo("memory-upkeep.json")).toBe(1);
    expect(state().bots[BOTS[1]!.id]?.lastUpdates?.note).toBe(NO_TEXT_ENGINE);
  });
});
