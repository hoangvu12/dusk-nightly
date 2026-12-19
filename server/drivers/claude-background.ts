import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnCli } from "../procs.ts";

type BackgroundFlag = "--tools" | "--no-session-persistence" | "--strict-mcp-config" | "--setting-sources" | "--disable-slash-commands" | "--restricted";

export const BACKGROUND_CALL_TIMEOUT_MS = 60_000;

export const READ_ONLY_TOOLS = ["Read", "Glob", "Grep"] as const;

/** Claude CLI 2.1.303: only alwaysThinkingEnabled keeps Haiku 5.5 from thinking; MAX_THINKING_TOKENS=0 still left it
 * thinking on about half the calls, and any --effort turns thinking back on. */
function backgroundSettings(model: string): string {
  return JSON.stringify(/haiku/i.test(model) ? { alwaysThinkingEnabled: false, disableAllHooks: true } : { disableAllHooks: true });
}

/** Isolated like a turn (no MCP servers, user or local settings) and with no built-in tools, each flag only where the CLI
 * accepts it. With `readFiles` the call has only READ_ONLY_TOOLS, confined by --restricted to the folder it runs in, for
 * at most `rounds` rounds of tool calls; null where the CLI cannot confine them. */
export function backgroundCallArgs(input: {
  model: string;
  outputFormat: "json" | "text";
  supports: (flag: BackgroundFlag) => boolean;
  /** False while DUSK_CLAUDE_INHERIT_USER_CONFIG asks for the person's own setup. */
  isolated: boolean;
  readFiles?: { rounds: number };
}): string[] | null {
  const args = ["-p", "--model", input.model, "--output-format", input.outputFormat, "--settings", backgroundSettings(input.model)];
  if (input.readFiles) {
    if (!input.supports("--restricted") || !input.supports("--tools") || !input.supports("--strict-mcp-config")) return null;
    const tools = READ_ONLY_TOOLS.join(",");
    args.push("--restricted", "--strict-mcp-config", "--tools", tools, "--allowedTools", tools, "--max-turns", String(input.readFiles.rounds + 1));
  } else if (input.supports("--tools")) args.push("--tools", "");
  if (input.supports("--no-session-persistence")) args.push("--no-session-persistence");
  if (input.supports("--disable-slash-commands")) args.push("--disable-slash-commands");
  if (input.isolated) {
    if (!input.readFiles && input.supports("--strict-mcp-config")) args.push("--strict-mcp-config");
    if (input.supports("--setting-sources")) args.push("--setting-sources", "project");
  }
  return args;
}

/** Runs in `folder`, or else in an empty temp folder so no project settings or files leak in; the caller removes the
 * temp folder once settled. */
export function spawnBackgroundCall(cli: string, args: string[], env: NodeJS.ProcessEnv, folder?: string) {
  const cwd = folder ?? mkdtempSync(join(tmpdir(), "dusk-claude-background-"));
  const removeCwd = () => {
    if (folder) return;
    try { rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  };
  try {
    return { child: spawnCli(cli, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env, botWork: true }), removeCwd };
  } catch (error) {
    removeCwd();
    throw error;
  }
}
