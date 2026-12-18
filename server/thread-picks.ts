import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";

const schema = z.record(z.string(), z.array(z.string()));

function threadLists(path: (botId: string) => string) {
  const read = (botId: string): Record<string, string[]> => {
    try {
      const parsed = schema.safeParse(JSON.parse(readFileSync(path(botId), "utf8")));
      if (parsed.success) return parsed.data;
    } catch {}
    return {};
  };
  return {
    of: (botId: string, threadId: string): string[] => read(botId)[threadId] ?? [],
    set(botId: string, threadId: string, names: readonly string[]): void {
      const file = path(botId);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileAtomic(file, `${JSON.stringify({ ...read(botId), [threadId]: [...names] }, null, 2)}\n`, { mode: 0o600 });
    },
  };
}

const skills = threadLists((botId) => join(DATA_DIR, "skill-state", botId, "thread-skills.json"));
const servers = threadLists((botId) => join(DATA_DIR, "mcp-state", botId, "thread-servers.json"));

export const threadSkills = skills.of;
export const setThreadSkills = skills.set;

export function addThreadMcpServer(botId: string, threadId: string, name: string): void {
  servers.set(botId, threadId, [...new Set([...servers.of(botId, threadId), name])]);
}

export function withThreadMcp<Bot extends { id: string; mcpServers?: string[] }>(bot: Bot, threadId: string): Bot {
  const added = servers.of(bot.id, threadId);
  return added.length && bot.mcpServers ? { ...bot, mcpServers: [...new Set([...bot.mcpServers, ...added])] } : bot;
}
