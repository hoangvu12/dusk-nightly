import { describe, expect, it } from "vitest";

import { createLearningOrigins } from "./learning-origins.ts";

function setup(options: { routine?: string; heartbeat?: string; api?: string } = {}) {
  return createLearningOrigins({
    routineRun: (threadId) => threadId === options.routine ? { routineName: "Price watch" } : null,
    heartbeat: (threadId) => threadId === options.heartbeat,
    internal: (threadId) => threadId === "internal",
    apiThread: (threadId) => threadId === options.api,
  });
}

describe("which turns feed skills", () => {
  it("counts a person's chat, never a routine run, the day watch, harness turns or the bot's API", () => {
    expect(setup().countsForSkills("t")).toBe(true);
    expect(setup({ routine: "r" }).countsForSkills("r")).toBe(false);
    expect(setup({ heartbeat: "w" }).countsForSkills("w")).toBe(false);
    expect(setup().countsForSkills("internal")).toBe(false);
    expect(setup({ api: "a" }).countsForSkills("a")).toBe(false);
  });

  it("names the routine a thread runs", () => {
    expect(setup({ routine: "r" }).routineName("r")).toBe("Price watch");
    expect(setup().routineName("t")).toBeUndefined();
  });
});
