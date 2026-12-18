import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { addThreadMcpServer, withThreadMcp } from "./thread-picks.ts";

describe("MCP servers turned on for one thread", () => {
  it("reach that thread's turns and no other thread's, and the bot's own list stays as it was", () => {
    const bot = { id: `bot-${randomUUID()}`, mcpServers: ["notes"] };
    addThreadMcpServer(bot.id, "coding", "claude-code:github");
    addThreadMcpServer(bot.id, "coding", "claude-code:github");
    expect(withThreadMcp(bot, "coding").mcpServers).toEqual(["notes", "claude-code:github"]);
    expect(withThreadMcp(bot, "main").mcpServers).toEqual(["notes"]);
    expect(bot.mcpServers).toEqual(["notes"]);
  });
});
