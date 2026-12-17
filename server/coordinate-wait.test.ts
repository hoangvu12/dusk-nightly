import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { waitForHelpers } from "./coordinate-wait.ts";
import type { Assignment } from "./runtime/types.ts";

const row = (id: string, patch: Partial<Assignment>): Assignment => ({ id, status: "running", ...patch }) as Assignment;

describe("waitForHelpers", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("returns every result once all helpers have settled", async () => {
    const rows = new Map([["a", row("a", {})], ["b", row("b", { status: "completed", reportedAt: 1, result: "B done" })]]);
    const waited = waitForHelpers(["a", "b"], id => rows.get(id));
    await vi.advanceTimersByTimeAsync(1_000);
    rows.set("a", row("a", { status: "failed", reportedAt: 2, result: "A failed" }));
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(waited).resolves.toMatchObject({ finished: true, timedOut: false, rows: [{ result: "A failed" }, { result: "B done" }] });
  });

  it("ends at a question without counting the helpers as finished", async () => {
    const rows = new Map([["a", row("a", { status: "needs_input", question: "Which file?" })], ["b", row("b", {})]]);
    await expect(waitForHelpers(["a", "b"], id => rows.get(id))).resolves.toMatchObject({ finished: false, timedOut: false });
  });

  it("times out at 45 s and leaves the helpers as they are", async () => {
    const waited = waitForHelpers(["a"], () => row("a", {}));
    let done = false;
    void waited.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(44_000);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(waited).resolves.toMatchObject({ finished: false, timedOut: true, rows: [{ status: "running" }] });
  });
});
