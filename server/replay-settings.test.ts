import { describe, expect, it } from "vitest";
import { z } from "zod";

import { replaySettings, replayToolHistoryEnabled } from "./replay-settings.ts";

describe("replaySettings", () => {
  // as server/config.ts takes them: added to the `context` group
  const context = z.object({ compactAt: z.number().optional() }).extend(replaySettings);

  it("is the replay's one setting, each optional, beside whatever else the group holds", () => {
    expect(Object.keys(replaySettings).sort()).toEqual(["replayToolHistory"]);
    expect(context.parse({})).toEqual({});
    expect(context.parse({ compactAt: 0.7, replayToolHistory: true }))
      .toEqual({ compactAt: 0.7, replayToolHistory: true });
  });

  it("takes replayToolHistory as a boolean only", () => {
    for (const value of [true, false]) expect(context.parse({ replayToolHistory: value })).toEqual({ replayToolHistory: value });
    for (const value of ["1", 1, "true", null]) expect(() => context.parse({ replayToolHistory: value })).toThrow();
  });
});

describe("replayToolHistoryEnabled", () => {
  const ON = { replayToolHistory: true };
  const NO_ENV: NodeJS.ProcessEnv = {};

  it("is off unless the setting is switched on", () => {
    expect(replayToolHistoryEnabled(undefined, NO_ENV)).toBe(false);
    expect(replayToolHistoryEnabled({}, NO_ENV)).toBe(false);
    expect(replayToolHistoryEnabled({ replayToolHistory: false }, NO_ENV)).toBe(false);
    expect(replayToolHistoryEnabled(ON, NO_ENV)).toBe(true);
  });

  it("lets DUSK_REPLAY_TOOL_HISTORY win over the file, both ways", () => {
    expect(replayToolHistoryEnabled(undefined, { DUSK_REPLAY_TOOL_HISTORY: "1" })).toBe(true);
    expect(replayToolHistoryEnabled({ replayToolHistory: false }, { DUSK_REPLAY_TOOL_HISTORY: "1" })).toBe(true);
    expect(replayToolHistoryEnabled(ON, { DUSK_REPLAY_TOOL_HISTORY: "0" })).toBe(false);
    // anything else is not an answer: the file decides
    for (const value of ["", "true", "yes", "2"]) {
      expect(replayToolHistoryEnabled(ON, { DUSK_REPLAY_TOOL_HISTORY: value })).toBe(true);
      expect(replayToolHistoryEnabled(undefined, { DUSK_REPLAY_TOOL_HISTORY: value })).toBe(false);
    }
  });
});
