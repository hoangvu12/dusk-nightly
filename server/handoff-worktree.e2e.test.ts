import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();

it("with isolation worktree, a teammate works in a new git worktree from the asker's commit, named in the receipt and in assignment_status", async () => {
  const gitBin = mkdtempSync(join(tmpdir(), "dusk-git-bin-"));
  symlinkSync(execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(), join(gitBin, "git"));
  const session = await launchVerificationServer({ ...process.env, DUSK_EXTRA_PATH: gitBin }, undefined, undefined, undefined, { scripted: true });
  const { url, dataDir } = session.info;
  const cli = (...args: string[]) => runControlDusk([...args, "--url", url]) as Promise<any>;
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json", origin: url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json() as any;
    expect(response.ok, `${method} ${path} ${response.status}: ${JSON.stringify(value)}`).toBe(true);
    return value;
  };
  const site = mkdtempSync(join(tmpdir(), "dusk-site-"));
  const plain = mkdtempSync(join(tmpdir(), "dusk-plain-"));
  const plan = join(dataDir, "room-plan.json");
  const gate = join(dataDir, "cliff-gate");
  const evidence = () => {
    try { return readFileSync(`${plan}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; }
  };
  const stepTexts = (botId: string) => evidence().filter((turn) => turn.botId === botId && Array.isArray(turn.evidence)).flatMap((turn) => turn.evidence)
    .filter((entry: any) => entry?.step).map((entry: any) => String(entry.response.result?.content?.[0]?.text ?? JSON.stringify(entry.response)));
  try {
    git(site, "init", "-q", "-b", "main");
    writeFileSync(join(site, "README.md"), "committed\n");
    git(site, "add", ".");
    git(site, "commit", "-qm", "first");
    const commit = git(site, "rev-parse", "HEAD");
    writeFileSync(join(site, "README.md"), "edited, not committed\n");

    const sam = (await cli("new-bot", "--name", "Sam")).bot;
    const ned = (await cli("new-bot", "--name", "Ned")).bot;
    const cliff = (await cli("new-bot", "--name", "Cliff")).bot;
    await api("PATCH", `/api/bots/${sam.id}`, { cwd: site });
    await api("PATCH", `/api/bots/${ned.id}`, { cwd: plain });
    const ask = (expectError = false) => ({ arguments: { bot_ids: [cliff.id], message: "Fix the README.", isolation: "worktree" }, ...(expectError ? { expectError } : {}) });
    const writePlan = (samTurns: unknown[]) => writeFileSync(plan, JSON.stringify({
      [sam.id]: { turns: samTurns },
      [ned.id]: { steps: [ask(true)], reply: "Could not hand it over" },
      [cliff.id]: { reply: "Fixed", gateFile: gate, writeFiles: { "cliff-was-here.txt": "yes" } },
    }));
    writePlan([{ steps: [ask()], reply: "Assigned" }]);

    await api("POST", `/api/bots/${sam.id}/messages`, { text: "Get Cliff fixing the README on its own branch." });
    await expect.poll(() => stepTexts(sam.id).length, { timeout: 40_000 }).toBe(1);
    const sent = JSON.parse(stepTexts(sam.id)[0]!);
    const receipt = sent.receipts[0];
    const [, path, branch] = /in a new git worktree at (\S+) on branch (\S+), from commit/.exec(receipt.detail) ?? [];
    expect(path, receipt.detail).toBeTruthy();
    expect(path!.startsWith(join(dataDir, "worktrees"))).toBe(true);
    expect(git(path!, "rev-parse", "HEAD")).toBe(commit);
    expect(git(path!, "branch", "--show-current")).toBe(branch);
    expect(readFileSync(join(path!, "README.md"), "utf8")).toBe("committed\n");

    writePlan([{ steps: [ask()], reply: "Assigned" }, { steps: [{ tool: "assignment_status", arguments: { id: receipt.requestId }, anyOutcome: true }], reply: "Done" }]);
    writeFileSync(gate, "go");
    await expect.poll(() => existsSync(join(path!, "cliff-was-here.txt")), { timeout: 40_000 }).toBe(true);
    expect(existsSync(join(site, "cliff-was-here.txt"))).toBe(false);
    await expect.poll(() => stepTexts(sam.id).length, { timeout: 40_000 }).toBe(2);
    expect(stepTexts(sam.id)[1]).toContain(`Worktree: ${path} on branch ${branch}.`);

    await api("POST", `/api/bots/${ned.id}/messages`, { text: "Get Cliff fixing the README on its own branch." });
    await expect.poll(() => stepTexts(ned.id).length, { timeout: 40_000 }).toBe(1);
    expect(stepTexts(ned.id)[0]).toMatch(/needs your folder to be a git repository/);
  } finally {
    await session.close();
    rmSync(site, { recursive: true, force: true });
    rmSync(plain, { recursive: true, force: true });
    rmSync(gitBin, { recursive: true, force: true });
  }
}, 150_000);
