import { describe, expect, it } from "vitest";

import { generalForPrompt, parseGeneral } from "./general-memory.ts";

const learned = (date: string, by: string, fact: string) => `- ${date} · learned by ${by} · ${fact}`;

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
