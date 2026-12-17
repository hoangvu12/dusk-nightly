import { describe, expect, it } from "vitest";
import { threadDepth } from "./self-threads.ts";

const parents: Record<string, string> = { child: "main", grandchild: "child", underRemote: "hosted", loopA: "loopB", loopB: "loopA" };
const depth = (threadId: string) => threadDepth(threadId, (id) => parents[id], (id) => (id === "hosted" ? 2 : undefined));

describe("threadDepth", () => {
  it("counts the parents a thread hangs under", () => {
    expect([depth("main"), depth("child"), depth("grandchild")]).toEqual([0, 1, 2]);
  });

  it("adds the depth a thread from another Device came with", () => {
    expect([depth("hosted"), depth("underRemote")]).toEqual([2, 3]);
  });

  it("counts a loop of parents as deep as threads go", () => {
    expect(depth("loopA")).toBe(3);
  });
});
