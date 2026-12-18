import { existsSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { mcpServerServes, parseStoredMcpServer } from "./mcp-registry.ts";

type ListedBot = { id: string; mcpServers?: string[] };
type Pinned = { botId: string; mcpServers: string[] };

const PINNED_FILE = "mcp-lists-pinned.json";

export function mcpListsToPin<Bot extends ListedBot>(bots: readonly Bot[], servers: Readonly<Record<string, unknown>> | undefined, claudeCode: readonly string[],
  runsClaudeCode: (bot: Bot) => boolean): Pinned[] {
  return bots.flatMap((bot) => {
    const dusk = bot.mcpServers ?? Object.entries(servers ?? {}).flatMap(([name, raw]) => {
      const parsed = parseStoredMcpServer(name, raw);
      return parsed.ok && mcpServerServes(parsed.server, bot.id) ? [name] : [];
    });
    const listed = [...new Set([...dusk, ...(runsClaudeCode(bot) ? claudeCode : [])])];
    return bot.mcpServers && listed.length === bot.mcpServers.length ? [] : [{ botId: bot.id, mcpServers: listed }];
  });
}

export function pinMcpListsOnce(dataDir: string, pinned: () => Pinned[], patch: (botId: string, mcpServers: string[]) => void): void {
  const file = join(dataDir, PINNED_FILE);
  if (existsSync(file)) return;
  for (const { botId, mcpServers } of pinned()) patch(botId, mcpServers);
  writeFileAtomic(file, JSON.stringify({ pinnedAt: Date.now() }), { mode: 0o600 });
}
