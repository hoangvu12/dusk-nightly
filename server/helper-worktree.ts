import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

import { augmentedPath } from "./env-path.ts";

const run = promisify(execFile);
const gitEnv = () => ({ ...process.env, PATH: augmentedPath() });
const git = async (cwd: string, args: string[]) => (await run("git", ["-C", cwd, ...args], { windowsHide: true, timeout: 60_000, env: gitEnv() })).stdout.trim();

export type WorktreeBase = { repo: string; commit: string; subfolder: string };
export type HelperWorktree = { repo: string; root: string; cwd: string; branch: string; commit: string };

const SHARED = 'Use isolation "shared" to work in your folder.';

export async function isolationBase(call: { away: boolean; thread: string; folder: string | undefined }): Promise<WorktreeBase | { error: string }> {
  if (call.away) return { error: `Isolation "worktree" works only for teammates on this computer. ${SHARED}` };
  if (call.thread !== "standing" && call.thread !== "new") return { error: 'Isolation "worktree" opens a new thread for each teammate; leave thread out or set it to "new".' };
  return worktreeBase(call.folder);
}

export async function worktreeBase(folder: string | undefined): Promise<WorktreeBase | { error: string }> {
  if (!folder) return { error: `Isolation "worktree" needs this conversation's own project folder, and it has none here. ${SHARED}` };
  let repo: string;
  try { repo = await git(folder, ["rev-parse", "--show-toplevel"]); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { error: `Isolation "worktree" needs git, and git was not found on this computer. ${SHARED}` };
    return { error: `Isolation "worktree" needs your folder to be a git repository, and ${folder} is not one. ${SHARED}` };
  }
  let commit: string;
  try { commit = await git(folder, ["rev-parse", "--verify", "HEAD^{commit}"]); } catch {
    return { error: `Isolation "worktree" starts from your folder's current commit, and ${repo} has no commit yet. ${SHARED}` };
  }
  return { repo, commit, subfolder: relative(repo, realpathSync(folder)) };
}

export async function createHelperWorktree(base: WorktreeBase, dataDir: string): Promise<HelperWorktree> {
  const token = randomBytes(4).toString("hex");
  const branch = `dusk/${token}`;
  const parent = join(worktreesDir(dataDir), basename(base.repo));
  mkdirSync(parent, { recursive: true });
  const root = join(parent, `dusk-${token}`);
  try { await git(base.repo, ["worktree", "add", "-b", branch, root, base.commit]); } catch (error) {
    throw new Error(`Unable to create the worktree: ${String((error as { stderr?: string }).stderr || (error as Error).message).trim().slice(0, 400)}`);
  }
  return { repo: base.repo, root, cwd: join(root, base.subfolder), branch, commit: base.commit };
}

export async function removeUntouchedWorktree(worktree: HelperWorktree): Promise<void> {
  try {
    if (await git(worktree.root, ["rev-parse", "HEAD"]) !== worktree.commit) return;
    await git(worktree.repo, ["worktree", "remove", worktree.root]);
    await git(worktree.repo, ["branch", "-D", worktree.branch]);
  } catch {}
}

export function worktreeField(cwd: string | null | undefined, dataDir: string): { worktree?: { path: string; branch?: string } } {
  if (!cwd) return {};
  const inside = relative(worktreesDir(dataDir), resolve(cwd));
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return {};
  try {
    const branch = execFileSync("git", ["-C", cwd, "branch", "--show-current"], { windowsHide: true, timeout: 5_000, encoding: "utf8", env: gitEnv() }).trim();
    return { worktree: { path: cwd, ...(branch ? { branch } : {}) } };
  } catch {
    return { worktree: { path: cwd } };
  }
}

function worktreesDir(dataDir: string): string {
  return join(dataDir, "worktrees");
}
