import { parseStoredMcpServer } from "./mcp-registry.ts";

type ListedBot = { id: string; mcpServers?: string[] };

export function sharedServerJoins(
  before: Readonly<Record<string, unknown>> | undefined,
  after: Readonly<Record<string, unknown>>,
  bots: readonly ListedBot[],
): Array<{ botId: string; mcpServers: string[] }> {
  const joining = Object.entries(after).flatMap(([name, raw]) => {
    const parsed = parseStoredMcpServer(name, raw);
    if (!parsed.ok) return [];
    if (before && Object.hasOwn(before, name)) {
      const was = parseStoredMcpServer(name, before[name]);
      if (!was.ok || was.server.bot === parsed.server.bot) return [];
    }
    return [{ name, bot: parsed.server.bot }];
  });
  return bots.flatMap((bot) => {
    const listed = bot.mcpServers;
    if (!listed) return [];
    const missing = joining.filter((server) => (server.bot ? server.bot === bot.id : listed.length > 0) && !listed.includes(server.name)).map((server) => server.name);
    return missing.length ? [{ botId: bot.id, mcpServers: [...listed, ...missing] }] : [];
  });
}
