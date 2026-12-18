import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { collectReruns, findFlakes, report } from "./ci-retry-candidates.mjs";

const recorded: Record<string, unknown> = JSON.parse(readFileSync(new URL("./ci-retry-candidates.fixture.json", import.meta.url), "utf8"));
const api = async (path: string) => {
  if (!(path in recorded)) throw new Error(`not recorded: ${path}`);
  return recorded[path];
};
const options = { repo: "example-org/example-app", workflow: "ci.yml", since: "2026-12-05", until: "2026-12-18", gate: "CI" };
const list = [{ file: "server/beta.test.ts", test: "keeps the cache warm", owner: "someone", reason: "r", since: "2026-12-01", expires: "2027-03-01" }];

describe("retry-list candidates from reruns", () => {
  it("finds the tests that failed and then passed on the same commit, and proposes the unlisted ones seen on two commits", async () => {
    const collected = await collectReruns(api, options);
    const { counts, flakes, proposals } = findFlakes(collected, list, "2026-12-18");

    expect(flakes.map((flake) => ({ test: `${flake.file} > ${flake.test}`, attempts: flake.attempts.size, commits: flake.shas.size, platforms: [...flake.platforms], listed: flake.listed }))).toEqual([
      { test: "server/alpha.test.ts > uploads > retries a dropped upload", attempts: 2, commits: 2, platforms: ["ubuntu"], listed: false },
      { test: "server/beta.test.ts > keeps the cache warm", attempts: 2, commits: 2, platforms: ["windows"], listed: true },
      { test: "server/epsilon.test.ts > drops a frame", attempts: 1, commits: 1, platforms: ["windows"], listed: false },
      { test: "server/zeta.test.ts > settles a queue", attempts: 1, commits: 1, platforms: ["ubuntu"], listed: false },
    ]);
    expect(proposals).toEqual([{
      file: "server/alpha.test.ts",
      test: "uploads > retries a dropped upload",
      owner: "",
      reason: "Failed 2 attempts on 2 commits (ubuntu) between 2026-12-09 and 2026-12-11; passed on a later attempt of the same commit.",
      since: "2026-12-18",
      expires: "2027-02-16",
    }]);
    expect(counts).toEqual({
      "listed flaky test": 2,
      "other named test": 1,
      "setup step": 1,
      "other error": 1,
      "no job ran": 1,
      cancelled: 1,
      "a cancelled job failed the summary gate": 1,
      "summary gate only": 0,
      passed: 0,
    });
    expect(report({ counts, flakes, proposals }, options, collected)).toContain("example-org/example-app ci.yml, 2026-12-05..2026-12-18: 9 runs, 8 rerun, 8 earlier attempts.");
  });
});
