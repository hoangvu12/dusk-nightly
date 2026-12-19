import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify, stripVTControlCharacters } from "node:util";
import { findRetryEntry, loadRetryList } from "./ci-retry-list.mjs";

export const EXPIRES_AFTER_DAYS = 60;
export const MIN_COMMITS_TO_PROPOSE = 2;
const SETUP_STEP = /^(Set up job|Run [\w.-]+\/[\w.-]+@|Run pnpm install)/;
const FAILED = new Set(["failure", "timed_out"]);

/** @param {string} log */
function failedTests(log) {
  return log.split("\n").flatMap((raw) => {
    const line = stripVTControlCharacters(raw.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ""));
    const match = /^\s*FAIL\s+(\S+) > (.+?)\s*$/.exec(line);
    return match ? [{ file: match[1], test: match[2] }] : [];
  });
}

/** @param {(path: string) => Promise<any>} api @param {string} path @param {string} key */
async function pages(api, path, key) {
  const items = [];
  for (let page = 1; ; page++) {
    const body = await api(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    items.push(...body[key]);
    if (body[key].length < 100 || items.length >= body.total_count) return items;
  }
}

/** @param {(path: string) => Promise<any>} api @param {{ repo: string, workflow: string, since: string, until: string, gate: string }} options */
export async function collectReruns(api, { repo, workflow, since, until, gate }) {
  const runs = await pages(api, `/repos/${repo}/actions/workflows/${workflow}/runs?created=${since}..${until}`, "workflow_runs");
  const reruns = runs.filter((run) => run.run_attempt > 1);
  const collected = [];
  for (const run of reruns) {
    const attempts = [];
    for (let number = 1; number <= run.run_attempt; number++) {
      const attempt = await api(`/repos/${repo}/actions/runs/${run.id}/attempts/${number}`);
      const jobs = await pages(api, `/repos/${repo}/actions/runs/${run.id}/attempts/${number}/jobs`, "jobs");
      attempts.push({
        number,
        conclusion: attempt.conclusion,
        created: attempt.run_started_at.slice(0, 10),
        jobs: await Promise.all(jobs.map(async (job) => {
          const failed = FAILED.has(job.conclusion) && job.name !== gate;
          return {
            name: job.name,
            conclusion: job.conclusion,
            gate: job.name === gate,
            failedStep: job.steps?.find((step) => FAILED.has(step.conclusion))?.name ?? "",
            tests: failed ? failedTests(await api(`/repos/${repo}/actions/jobs/${job.id}/logs`)) : [],
          };
        })),
      });
    }
    collected.push({ id: run.id, sha: run.head_sha, attempts });
  }
  return { total: runs.length, runs: collected };
}

const CATEGORIES = ["listed flaky test", "other named test", "setup step", "other error", "no job ran", "cancelled", "a cancelled job failed the summary gate", "summary gate only", "passed"];

/** @param {{ jobs: any[], conclusion: string }} attempt @param {import("./ci-retry-list.mjs").RetryEntry[]} list */
function category(attempt, list) {
  const failed = attempt.jobs.filter((job) => FAILED.has(job.conclusion) && !job.gate);
  const tests = failed.flatMap((job) => job.tests);
  if (attempt.jobs.length === 0) return "no job ran";
  if (tests.some((test) => findRetryEntry(list, test))) return "listed flaky test";
  if (tests.length) return "other named test";
  if (failed.some((job) => SETUP_STEP.test(job.failedStep))) return "setup step";
  if (failed.length) return "other error";
  if (attempt.conclusion === "cancelled") return "cancelled";
  if (attempt.jobs.some((job) => job.conclusion === "cancelled")) return "a cancelled job failed the summary gate";
  return attempt.conclusion === "success" ? "passed" : "summary gate only";
}

const platform = (jobName) => /\b(ubuntu|windows|macos)/i.exec(jobName)?.[1].toLowerCase() ?? jobName;

/** @param {Awaited<ReturnType<typeof collectReruns>>} collected @param {import("./ci-retry-list.mjs").RetryEntry[]} list @param {string} today */
export function findFlakes({ runs }, list, today) {
  const counts = Object.fromEntries(CATEGORIES.map((name) => [name, 0]));
  const flakes = new Map();
  for (const run of runs) {
    for (const [index, attempt] of run.attempts.entries()) {
      if (index === run.attempts.length - 1) continue;
      counts[category(attempt, list)]++;
      for (const job of attempt.jobs) {
        for (const test of job.tests) {
          const passedLater = run.attempts.slice(index + 1).some((later) => later.jobs.some((again) => again.name === job.name
            && (again.conclusion === "success" || (again.tests.length > 0 && !again.tests.some((other) => other.file === test.file && other.test === test.test)))));
          if (!passedLater) continue;
          const key = `${test.file} > ${test.test}`;
          const flake = flakes.get(key) ?? { ...test, attempts: new Set(), shas: new Set(), platforms: new Set(), first: attempt.created, last: attempt.created, listed: Boolean(findRetryEntry(list, test)) };
          flake.attempts.add(`${run.id}/${attempt.number}`);
          flake.shas.add(run.sha);
          flake.platforms.add(platform(job.name));
          if (attempt.created < flake.first) flake.first = attempt.created;
          if (attempt.created > flake.last) flake.last = attempt.created;
          flakes.set(key, flake);
        }
      }
    }
  }
  const found = [...flakes.values()].sort((a, b) => b.attempts.size - a.attempts.size || a.file.localeCompare(b.file) || a.test.localeCompare(b.test));
  const expires = new Date(Date.parse(today) + EXPIRES_AFTER_DAYS * 86_400_000).toISOString().slice(0, 10);
  const proposals = found.filter((flake) => !flake.listed && flake.shas.size >= MIN_COMMITS_TO_PROPOSE).map((flake) => ({
    file: flake.file,
    test: flake.test,
    owner: "",
    reason: `Failed ${flake.attempts.size} ${flake.attempts.size === 1 ? "attempt" : "attempts"} on ${flake.shas.size} ${flake.shas.size === 1 ? "commit" : "commits"} (${[...flake.platforms].sort().join(", ")}) between ${flake.first} and ${flake.last}; passed on a later attempt of the same commit.`,
    since: today,
    expires,
  }));
  return { counts, flakes: found, proposals };
}

/** @param {ReturnType<typeof findFlakes>} found @param {{ repo: string, workflow: string, since: string, until: string }} options @param {Awaited<ReturnType<typeof collectReruns>>} collected */
export function report({ counts, flakes, proposals }, { repo, workflow, since, until }, collected) {
  const earlier = collected.runs.reduce((sum, run) => sum + run.attempts.length - 1, 0);
  const cell = (text) => String(text).replace(/\|/g, "\\|");
  return [
    `${repo} ${workflow}, ${since}..${until}: ${collected.total} runs, ${collected.runs.length} rerun, ${earlier} earlier attempts.`,
    "",
    "Earlier attempts by what failed (each attempt once, first match wins):",
    "",
    "| What failed | Attempts |",
    "|---|---:|",
    ...CATEGORIES.map((name) => `| ${name} | ${counts[name]} |`),
    "",
    "Tests that failed, then passed on a later attempt of the same commit:",
    "",
    "| Test | Attempts | Commits | Platforms | Listed |",
    "|---|---:|---:|---|---|",
    ...flakes.map((flake) => `| \`${cell(flake.file)}\` > ${cell(flake.test)} | ${flake.attempts.size} | ${flake.shas.size} | ${[...flake.platforms].sort().join(", ")} | ${flake.listed ? "yes" : "no"} |`),
    "",
    `Proposed scripts/testing/ci-retry-list.json entries, for unlisted tests seen on at least ${MIN_COMMITS_TO_PROPOSE} commits (name an owner before adding one):`,
    "",
    JSON.stringify(proposals, null, 2),
    "",
  ].join("\n");
}

const gh = promisify(execFile);

/** @param {string} path */
async function githubApi(path) {
  const { stdout } = await gh("gh", ["api", "--allow-escape-sequences", path], { maxBuffer: 512 * 1024 * 1024 });
  return path.endsWith("/logs") ? stdout : JSON.parse(stdout);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { repo: { type: "string" }, since: { type: "string" }, until: { type: "string" }, workflow: { type: "string", default: "ci.yml" }, gate: { type: "string", default: "CI" } } });
  if (!values.repo || !values.since || !values.until) throw new Error("usage: ci-retry-candidates.mjs --repo owner/name --since YYYY-MM-DD --until YYYY-MM-DD [--workflow ci.yml] [--gate CI]");
  const collected = await collectReruns(githubApi, values);
  process.stdout.write(report(findFlakes(collected, loadRetryList(), new Date().toISOString().slice(0, 10)), values, collected));
}
