import { describe, expect, it } from "vitest";
import { DEFAULT_VOICE } from "./character.ts";
import { buildSystemPrompt } from "./system-prompt.ts";
import { beatPrompt } from "./turn-beats.ts";
import { buildLearnPrompt, AUTHORING_STANDARDS } from "./skill-learn.ts";

describe("bot voice", () => {
  it("gives a bot with no SOUL.md the default voice, and lets a SOUL.md the person wrote replace it", () => {
    expect(buildSystemPrompt("You are Pip.", "", []).text).toContain(`Your voice: ${DEFAULT_VOICE}, as serious as your role, the moment and your talking style call for.`);
    const written = buildSystemPrompt("You are Forge.", "Terse and exact. No jokes.", []).text;
    expect(written).toContain("Terse and exact. No jokes.");
    expect(written).not.toContain(DEFAULT_VOICE);
  });

  it("writes the app's short lines in the bot's role and voice", () => {
    const input = { name: "Forge", title: "Ops", ask: "what's failing on #214", steps: [], said: [] };
    expect(beatPrompt("ack", input)).toContain(`Forge, Ops, texts in plain words: ${DEFAULT_VOICE}.`);
    expect(beatPrompt("ack", { ...input, title: undefined, soul: "Terse and exact." })).toContain("About Forge, in its own setup: Terse and exact.");
  });
});

describe("skill authoring", () => {
  it("keeps a skill to this person's non-obvious rules, leaves general knowledge out, and still reports the change in a line", () => {
    expect(AUTHORING_STANDARDS).toContain("Anything a capable model already knows");
    expect(AUTHORING_STANDARDS).toContain('"When <condition>, <do this>"');
    expect(AUTHORING_STANDARDS).not.toMatch(/known good practice|well-regarded/);
    const learn = buildLearnPrompt("how we cut a release");
    expect(learn).not.toContain("well-regarded sources");
    expect(learn).toContain("Leave general knowledge of the tool or field out");
    expect(learn).toContain("tell the user the skill name and a one-line summary");
  });
});
