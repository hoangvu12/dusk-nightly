import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { CLAUDE_CODE_MCP_PREFIX } from "../shared/app-settings.ts";
import { MAX_MCP_SERVERS, mcpServerNameError } from "./mcp-registry.ts";
import { topLevelJsonMember } from "./setup-import.ts";

const CLAUDE_CODE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_LISTED = 100;

export const isClaudeCodeKey = (name: string): boolean => name.startsWith(CLAUDE_CODE_MCP_PREFIX);

let read: { file: string; stamp: string; servers: Record<string, Record<string, unknown>> } | null = null;

/** Claude Code keeps its user-scope MCP servers in the top-level `mcpServers` of ~/.claude.json. */
export function claudeCodeServers(home = homedir()): Record<string, Record<string, unknown>> {
  const file = join(home, ".claude.json");
  let stamp: string;
  try {
    const stat = statSync(file);
    stamp = `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return {};
  }
  if (read?.file === file && read.stamp === stamp) return read.servers;
  const servers: Record<string, Record<string, unknown>> = {};
  try {
    const found = topLevelJsonMember(readFileSync(file, "utf8"), "mcpServers");
    for (const [name, server] of Object.entries(found && typeof found === "object" ? found : {})) {
      if (CLAUDE_CODE_NAME.test(name) && server && typeof server === "object" && !Array.isArray(server)) servers[`${CLAUDE_CODE_MCP_PREFIX}${name}`] = server;
    }
  } catch {}
  read = { file, stamp, servers };
  return servers;
}

export function claudeCodeMcpFor(botMcpServers: readonly string[] | undefined, home?: string): Record<string, Record<string, unknown>> {
  return Object.fromEntries(Object.entries(claudeCodeServers(home))
    .filter(([key]) => !botMcpServers || botMcpServers.includes(key))
    .map(([key, server]) => [key.slice(CLAUDE_CODE_MCP_PREFIX.length), server]));
}

export function botMcpListError(names: readonly unknown[]): string | null {
  if (names.some((name) => typeof name !== "string" || (isClaudeCodeKey(name) ? !CLAUDE_CODE_NAME.test(name.slice(CLAUDE_CODE_MCP_PREFIX.length)) : mcpServerNameError(name) !== null))) {
    return "mcpServers must be a list of server names, or null";
  }
  const own = names.filter((name) => !isClaudeCodeKey(name as string)).length;
  return own > MAX_MCP_SERVERS || names.length > MAX_LISTED ? `Select at most ${MAX_MCP_SERVERS} MCP servers added in dusk bot.` : null;
}
