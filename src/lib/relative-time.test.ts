import { describe, expect, it } from "vitest";

import { relativeTime } from "./relative-time";

describe("relativeTime", () => {
  const now = Date.UTC(2026, 8, 10, 12, 0, 0);
  it.each([
    [10_000, "just now"],
    [3 * 60_000, "3 min ago"],
    [59 * 60_000, "59 min ago"],
    [2 * 3_600_000, "2 hr ago"],
    [26 * 3_600_000, "yesterday"],
    [3 * 86_400_000, "3 days ago"],
  ])("%d ms ago reads %s", (ago, label) => {
    expect(relativeTime(now - ago, now)).toBe(label);
  });

  it("falls back to a date past a week and never goes negative", () => {
    expect(relativeTime(now - 10 * 86_400_000, now)).toMatch(/Aug|Sep/);
    expect(relativeTime(now + 60_000, now)).toBe("just now");
  });
});
