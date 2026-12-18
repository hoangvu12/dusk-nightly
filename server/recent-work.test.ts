import { describe, expect, it } from "vitest";

import { parseSince, parseUntil } from "./recent-work.ts";

describe("parseSince", () => {
  const now = new Date(2026, 8, 16, 10, 30).getTime();
  it("reads spans, day words, epochs and dates; refuses the rest", () => {
    expect(parseSince("24h", now)).toBe(now - 86_400_000);
    expect(parseSince(" 3d ", now)).toBe(now - 3 * 86_400_000);
    expect(parseSince("2w", now)).toBe(now - 14 * 86_400_000);
    expect(parseSince("today", now)).toBe(new Date(2026, 8, 16).getTime());
    expect(parseSince("Yesterday", now)).toBe(new Date(2026, 8, 15).getTime());
    expect(parseSince(String(now), now)).toBe(now);
    expect(parseSince("2026-09-01T00:00:00Z", now)).toBe(Date.UTC(2026, 8, 1));
    expect(parseSince("soon", now)).toBeNull();
    expect(parseSince("", now)).toBeNull();
  });

  it("reads a bare date as the start of that local day, like yesterday and other typed dates", () => {
    const previousTimezone = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    try {
      const localNow = new Date(2026, 8, 16, 10, 30).getTime();
      expect(parseSince("2026-09-15", localNow)).toBe(new Date(2026, 8, 15).getTime());
      expect(parseSince("2026-09-15", localNow)).toBe(parseSince("yesterday", localNow));
      expect(parseSince("2026-09-15", localNow)).toBe(parseSince("2026-09-15 00:00", localNow));
      expect(parseSince("2026-09-01T00:00:00Z", localNow)).toBe(Date.UTC(2026, 8, 1));
    } finally {
      if (previousTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = previousTimezone;
    }
  });
});

describe("parseUntil", () => {
  // Both ends are built in the process's own zone, so the day boundaries agree wherever the suite runs.
  const endOf = (year: number, month: number, day: number) => new Date(year, month, day, 23, 59, 59, 999).getTime();

  it("closes a window on the last instant of a named day, so one day is a whole day", () => {
    const now = new Date(2026, 8, 16, 10, 30).getTime();
    expect(parseUntil("2026-09-15", now)).toBe(endOf(2026, 8, 15));
    expect(parseUntil("today", now)).toBe(endOf(2026, 8, 16));
    expect(parseUntil("Yesterday", now)).toBe(endOf(2026, 8, 15));
    expect(parseUntil("2026-09-15", now)).toBeGreaterThan(parseSince("2026-09-15", now)!);
  });

  it("leaves spans, epochs and explicit clock times as the instant they name", () => {
    const now = new Date(2026, 8, 16, 10, 30).getTime();
    expect(parseUntil("24h", now)).toBe(parseSince("24h", now));
    expect(parseUntil(String(now), now)).toBe(now);
    expect(parseUntil("2026-09-15 09:00", now)).toBe(new Date(2026, 8, 15, 9).getTime());
    expect(parseUntil("2026-09-01T00:00:00Z", now)).toBe(Date.UTC(2026, 8, 1));
    expect(parseUntil("soon", now)).toBeNull();
    expect(parseUntil("", now)).toBeNull();
  });
});
