// How every bot talks: one app-level choice (warm by default), saved with the app config and put in every bot's prompt.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DATA_DIR, loadConfig, parseConfigPatch, saveConfig } from "./config.ts";
import { buildSystemPrompt } from "./system-prompt.ts";
import { TALK_HABITS_PROMPT } from "./reply-habits.ts";
import { talkingStylePrompt } from "./talking-style.ts";
import { DEFAULT_TALKING_STYLE, TALKING_STYLES, talkingStyleOf } from "../shared/talking-style.ts";

/** the guide as it sits in the prompt: one heading level under the prompt's own "# How you talk" */
const guide = (style: string) => readFileSync(new URL(`./prompts/talking-style/${style}.md`, import.meta.url), "utf8").trim().replace(/^(#+) /gm, "#$1 ");

describe("the talking style setting", () => {
  it("is casual, warm or native, and warm when none was chosen", () => {
    expect(TALKING_STYLES).toEqual(["casual", "warm", "native"]);
    expect(DEFAULT_TALKING_STYLE).toBe("warm");
    expect(talkingStyleOf(undefined)).toBe("warm");
    expect(talkingStyleOf("loud")).toBe("warm");
    for (const style of TALKING_STYLES) expect(parseConfigPatch({ talkingStyle: style })).toEqual({ talkingStyle: style });
    expect(() => parseConfigPatch({ talkingStyle: "loud" })).toThrow();
  });

  it("is saved with the app config and keeps the rest of it", () => {
    const path = join(DATA_DIR, "config.json");
    mkdirSync(DATA_DIR, { recursive: true });
    try {
      saveConfig({ language: "de" });
      expect(loadConfig().talkingStyle).toBeUndefined();
      saveConfig({ talkingStyle: "casual" });
      expect(loadConfig()).toMatchObject({ talkingStyle: "casual", language: "de" });
      saveConfig({ talkingStyle: "native" });
      expect(JSON.parse(readFileSync(path, "utf8")).talkingStyle).toBe("native");
    } finally {
      rmSync(path, { force: true });
    }
  });
});

describe("the talking style in every bot's prompt", () => {
  it("carries the chosen guide word for word, warm when none was chosen", () => {
    for (const style of TALKING_STYLES) {
      const built = buildSystemPrompt("You are Kiwi.", "", [], undefined, { talkingStyle: style });
      expect(built.text).toContain(guide(style));
      for (const other of TALKING_STYLES.filter((each) => each !== style)) expect(built.text).not.toContain(guide(other));
    }
    expect(buildSystemPrompt("You are Kiwi.", "", []).text).toContain(guide("warm"));
    expect(talkingStylePrompt(undefined)).toBe(talkingStylePrompt("warm"));
  });

  it("sits in the stable half right before the habits, so a change reaches the next turn like a SOUL.md edit", () => {
    const parts = [{ id: "memory", label: "Memory", text: " Your memory: likes tea." }];
    const warm = buildSystemPrompt("You are Kiwi.", "Be brief.", parts, undefined, { talkingStyle: "warm" });
    const casual = buildSystemPrompt("You are Kiwi.", "Be brief.", parts, undefined, { talkingStyle: "casual" });
    expect(warm.sections.map((section) => section.id).slice(3, 6)).toEqual(["talking-style", "talk-habits", "reply-habits"]);
    expect(warm.stable).toContain(talkingStylePrompt("warm").trimStart() + TALK_HABITS_PROMPT);
    expect(warm.volatile).toBe(casual.volatile);
    expect(warm.stable).not.toBe(casual.stable);
  });

  it("makes a longer answer easy to scan in every style, and still keeps a short question short", () => {
    for (const style of TALKING_STYLES) {
      const text = buildSystemPrompt("You are Kiwi.", "", [], undefined, { talkingStyle: style }).text;
      for (const rule of [
        "A longer answer (several parts, steps, numbers or options): the point in one plain sentence, then short bullets or a numbered list, one idea per line",
        "their to-dos and blockers get their own short list",
        "Brief means fewer ideas, not clipped sentences",
        "a yes/no one gets a sentence or two, not a definition",
      ]) expect(text, style).toContain(rule);
      expect(guide(style)).not.toContain(String.fromCharCode(0x2014));
    }
  });

  it("keeps each guide to its own tone, with a few varied examples and no counts of words or bubbles", () => {
    for (const style of TALKING_STYLES) {
      const examples = guide(style).split("### Examples")[1]!.split("\n").filter((line) => line.startsWith("- "));
      expect(examples.length, style).toBeGreaterThanOrEqual(3);
      expect(examples.length, style).toBeLessThanOrEqual(4);
      expect(guide(style)).not.toMatch(/ --- |my bad|\d+ (?:to \d+ )?(?:words|bubbles|sentences)/i);
    }
  });
});
