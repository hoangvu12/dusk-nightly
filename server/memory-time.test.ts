import { describe, expect, it } from "vitest";

import { factDates } from "./memory-time.ts";

describe("dates a fact names", () => {
  it("reads days, months, seasons and years", () => {
    expect(factDates("Flew to Kyoto on 2026-04-10")).toEqual({ start: "2026-04-10", end: "2026-04-10" });
    expect(factDates("Trip to Kyoto in April 2026 with Sam")).toEqual({ start: "2026-04-01", end: "2026-04-30" });
    expect(factDates("Moved on March 3, 2026")).toEqual({ start: "2026-03-03", end: "2026-03-03" });
    expect(factDates("Spent spring 2025 in Goa")).toEqual({ start: "2025-03-01", end: "2025-05-31" });
    expect(factDates("Joined Fernhill in 2024")).toEqual({ start: "2024-01-01", end: "2024-12-31" });
    expect(factDates("Prefers short replies")).toBeNull();
  });
});
