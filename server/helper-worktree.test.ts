import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPathCache } from "./env-path.ts";
import { createHelperWorktree, worktreeField, removeUntouchedWorktree, worktreeBase } from "./helper-worktree.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();

let root: string, repo: string, dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "helper-worktree-"));
  repo = join(root, "site");
  dataDir = join(root, "data");
  mkdirSync(join(repo, "app"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "app", "index.ts"), "committed\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "first");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const base = async (folder: string) => {
  const found = await worktreeBase(folder);
  if ("error" in found) throw new Error(found.error);
  return found;
};

describe("helper worktrees", () => {
  it("starts from the folder's current commit on its own branch, in the same subfolder, without uncommitted edits", async () => {
    writeFileSync(join(repo, "app", "index.ts"), "edited, not committed\n");
    writeFileSync(join(repo, "app", "draft.txt"), "untracked\n");
    const worktree = await createHelperWorktree(await base(join(repo, "app")), dataDir);

    expect(worktree.cwd).toBe(join(worktree.root, "app"));
    expect(readFileSync(join(worktree.cwd, "index.ts"), "utf8")).toBe("committed\n");
    expect(existsSync(join(worktree.cwd, "draft.txt"))).toBe(false);
    expect(git(worktree.cwd, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "HEAD"));
    expect(git(worktree.cwd, "branch", "--show-current")).toBe(worktree.branch);
    expect(worktreeField(worktree.cwd, dataDir)).toEqual({ worktree: { path: worktree.cwd, branch: worktree.branch } });
    expect(worktreeField(repo, dataDir)).toEqual({});
  });

  it("gives each helper its own worktree and branch", async () => {
    const from = await base(repo);
    const [a, b] = [await createHelperWorktree(from, dataDir), await createHelperWorktree(from, dataDir)];
    expect(a.root).not.toBe(b.root);
    expect(a.branch).not.toBe(b.branch);
  });

  it("refuses a folder that is not a git repository, or one with no commit yet", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    expect(await worktreeBase(plain)).toEqual({ error: expect.stringContaining("is not one") });
    git(plain, "init", "-q");
    expect(await worktreeBase(plain)).toEqual({ error: expect.stringContaining("has no commit yet") });
    expect(await worktreeBase(undefined)).toEqual({ error: expect.stringContaining("has none here") });
  });

  it("says git is missing, not that the folder is no repository, when git cannot be found", async () => {
    vi.stubEnv("DUSK_TEST_SEALED_PATH", "1");
    vi.stubEnv("PATH", join(root, "empty"));
    resetPathCache();
    try {
      expect(await worktreeBase(repo)).toEqual({ error: expect.stringContaining("git was not found on this computer") });
    } finally {
      vi.unstubAllEnvs();
      resetPathCache();
    }
  });

  it("removes only a worktree that is exactly as created", async () => {
    const from = await base(repo);
    const untouched = await createHelperWorktree(from, dataDir);
    const dirty = await createHelperWorktree(from, dataDir);
    const committed = await createHelperWorktree(from, dataDir);
    writeFileSync(join(dirty.root, "wip.txt"), "uncommitted\n");
    writeFileSync(join(committed.root, "done.txt"), "work\n");
    git(committed.root, "add", ".");
    git(committed.root, "commit", "-qm", "helper work");

    for (const worktree of [untouched, dirty, committed]) await removeUntouchedWorktree(worktree);

    const branches = git(repo, "branch", "--format=%(refname:short)").split("\n");
    expect(existsSync(untouched.root)).toBe(false);
    expect(branches).not.toContain(untouched.branch);
    expect(existsSync(join(dirty.root, "wip.txt"))).toBe(true);
    expect(branches).toContain(dirty.branch);
    expect(existsSync(join(committed.root, "done.txt"))).toBe(true);
    expect(branches).toContain(committed.branch);
  });
});
