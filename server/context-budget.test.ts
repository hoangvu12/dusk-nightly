import { expect, it } from "vitest";
import { compactionReading, contextWindowFor, DEFAULT_CONTEXT_WINDOW } from "./context-budget.ts";

it("ignores invalid provider readings", () => {
  for (const value of [NaN, Infinity, 0, -1]) expect(contextWindowFor(undefined, undefined, value)).toBe(DEFAULT_CONTEXT_WINDOW);
});

it("takes a driver's reading unless the driver reports it for the meter only", () => {
  const reading = { tokens: 190_000, window: 200_000 };
  expect(compactionReading({}, reading)).toBe(reading);
  expect(compactionReading(undefined, reading)).toBe(reading);
  expect(compactionReading({ contextReading: "meter" }, reading)).toBeUndefined();
  expect(compactionReading({ contextReading: "meter" }, undefined)).toBeUndefined();
  expect(contextWindowFor("unknown-model", undefined, compactionReading({ contextReading: "meter" }, reading)?.window)).toBe(DEFAULT_CONTEXT_WINDOW);
});
