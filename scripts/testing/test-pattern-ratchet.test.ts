import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { ALLOW_MARK, PATTERNS, isTestFile, patternLines, type PatternCounts, type PatternKey } from "./test-patterns.ts";

const ROOT = new URL("../../", import.meta.url);
const LISTED: Record<string, PatternCounts> = JSON.parse(readFileSync(new URL("test-pattern-ratchet.json", import.meta.url), "utf8"));

function testFiles(): string[] {
  return execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n")
    .filter(isTestFile)
    .filter((file) => existsSync(new URL(file, ROOT)));
}

describe("tests pin no internals", () => {
  it("no test file gains a markup assertion, a read of source text, a fake of React or our modules, or a spy on our code", () => {
    const problems: string[] = [];
    for (const file of testFiles()) {
      const found = patternLines(readFileSync(new URL(file, ROOT), "utf8"));
      for (const [key, lines] of Object.entries(found) as [PatternKey, number[]][]) {
        const listed = LISTED[file]?.[key] ?? 0;
        if (lines.length <= listed) continue;
        const pattern = PATTERNS[key];
        problems.push(`${file}: ${lines.length} × ${pattern.name} (lines ${[...new Set(lines)].join(", ")}), ${listed} allowed. Instead, ${pattern.fix}.`);
      }
    }
    expect(problems, `Older files are listed in scripts/testing/test-pattern-ratchet.json and may only go down. A true exception takes "${ALLOW_MARK} <reason>" on its line.`).toEqual([]);
  });
});
