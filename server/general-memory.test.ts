import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { generalForPrompt, listGeneralHistory, parseGeneral, restoreGeneralHistory } from "./general-memory.ts";

const learned = (date: string, by: string, fact: string) => `- ${date} · learned by ${by} · ${fact}`;

beforeEach(() => {
  rmSync(DATA_DIR, { recursive: true, force: true });
});

describe("what loads each turn", () => {
  it("is the same text when everything fits, so the cached prompt stays the same", () => {
    const text = `I work at Fernhill.\n${learned("2026-11-01", "Scout", "Prefers short replies")}`;
    expect(generalForPrompt(text)).toEqual({ text, omitted: [] });
  });

  it("keeps the person's own lines and health facts, then the newest learned lines within the budget", () => {
    const text = [
      "My name is Priya.",
      learned("2026-01-01", "Scout", "Is allergic to peanuts"),
      learned("2026-02-01", "Scout", "Likes long walks on Sundays"),
      learned("2026-03-01", "Scout", "Plays the cello"),
      learned("2026-04-01", "Forge", "Prefers dark mode everywhere"),
    ].join("\n");
    const { text: loaded, omitted } = generalForPrompt(text, 120);
    expect(loaded).toContain("My name is Priya.");
    expect(loaded).toContain("allergic to peanuts");
    expect(loaded).toContain("dark mode");
    expect(omitted.map((line) => line.fact)).toEqual(["Likes long walks on Sundays", "Plays the cello"]);
  });

  it("reads the person's own lines as undated and learned lines with their date and bot", () => {
    expect(parseGeneral(`# About\n- Lives in Lisbon\n\n${learned("2026-11-01", "Scout", "Is vegetarian")}`).map(({ fact, learned: byBot, date, by }) => ({ fact, byBot, date, by }))).toEqual([
      { fact: "Lives in Lisbon", byBot: false, date: null, by: null },
      { fact: "Is vegetarian", byBot: true, date: "2026-11-01", by: "Scout" },
    ]);
  });
});

describe("the About me history", () => {
  it("puts a line back as it was, once, and keeps no copy of it after", () => {
    const line = learned("2026-11-01", "Scout", "Priya lives in Lisbon");
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(join(DATA_DIR, "general-memory-history.json"), JSON.stringify({
      entries: [{ id: "h1", line, fact: "Priya lives in Lisbon", reason: "replaced", by: "Priya lives in Porto", at: 1 }],
    }));
    const text = ["Lives in Lisbon", learned("2026-11-14", "Scout", "Priya lives in Porto")].join("\n");
    expect(listGeneralHistory()).toMatchObject([{ id: "h1", reason: "replaced" }]);
    const restored = restoreGeneralHistory("h1", text)!;
    expect(restored.aboutMe).toBe(`${text}\n${line}`);
    expect(listGeneralHistory()).toEqual([]);
    expect(restoreGeneralHistory("h1", text)).toBeNull();
  });
});
