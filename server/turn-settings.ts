import { lstatSync, mkdirSync, readlinkSync, rmdirSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { AppSettings } from "../shared/app-settings.ts";
import { claudeCodeMcpFor } from "./claude-code-mcp.ts";
import { mcpCallTimeoutMinutes, type AppConfig } from "./config.ts";
import { correctiveRounds } from "./host/loop-guard.ts";

/** A folder whose `.claude/skills` links to the person's own `~/.claude/skills`, for Claude Code's `--add-dir`: each skill
 * loads as it is on disk, scripts and references included, and edits arrive live. Null when there is nothing to link. */
export function claudeUserSkillsDir(dataDir: string, home = homedir()): string | null {
  const source = join(home, ".claude", "skills");
  try {
    if (!statSync(source).isDirectory()) return null;
  } catch {
    return null;
  }
  const root = join(dataDir, "claude-user-skills");
  const link = join(root, ".claude", "skills");
  try {
    if (resolve(readlinkSync(link)) === resolve(source)) return root;
  } catch {}
  try {
    mkdirSync(join(root, ".claude"), { recursive: true, mode: 0o700 });
    try {
      if (lstatSync(link).isSymbolicLink()) unlinkSync(link);
    } catch {}
    symlinkSync(source, link, process.platform === "win32" ? "junction" : "dir");
    return root;
  } catch {
    return null;
  }
}

/** The link and its folders, once the switch is off; only the link itself, never what it points to. */
export function forgetClaudeUserSkillsDir(dataDir: string): void {
  const root = join(dataDir, "claude-user-skills");
  const link = join(root, ".claude", "skills");
  try {
    if (lstatSync(link).isSymbolicLink()) {
      try {
        unlinkSync(link);
      } catch {
        // A Windows junction is removed as a folder.
        rmdirSync(link);
      }
    }
  } catch {}
  for (const folder of [join(root, ".claude"), root]) {
    try {
      rmdirSync(folder);
    } catch {}
  }
}

/** The fields of an engine turn that come from Settings. */
export function settingsTurnFields(cfg: AppConfig, shared: AppSettings, dataDir: string, restrictsMcp: boolean, botMcpServers: readonly string[] | undefined, home = homedir()): {
  claudeCodeMcp?: Record<string, Record<string, unknown>>;
  userSkillsDir?: string;
  claudeUserSetupDir?: string;
  mcpCallTimeoutMs: number;
  toolErrorCorrectiveRounds?: number;
} {
  const userSkillsDir = shared.claudeUserSkills ? claudeUserSkillsDir(dataDir, home) : null;
  if (!shared.claudeUserSkills) forgetClaudeUserSkillsDir(dataDir);
  const rounds = correctiveRounds(cfg);
  const claudeCodeMcp = shared.claudeUserMcp && !restrictsMcp ? claudeCodeMcpFor(botMcpServers, home) : {};
  return {
    ...(Object.keys(claudeCodeMcp).length ? { claudeCodeMcp } : {}),
    ...(userSkillsDir ? { userSkillsDir } : {}),
    ...(shared.claudeUserSetup ? { claudeUserSetupDir: join(home, ".claude") } : {}),
    mcpCallTimeoutMs: mcpCallTimeoutMinutes(cfg) * 60_000,
    ...(rounds === undefined ? {} : { toolErrorCorrectiveRounds: rounds }),
  };
}
