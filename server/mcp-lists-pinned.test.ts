import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { mcpListsToPin, pinMcpListsOnce } from "./mcp-lists-pinned.ts";

const servers = {
  notes: { command: "npx", args: ["-y", "notes-mcp"], env: {}, enabled: true },
  linear: { type: "http", url: "https://mcp.linear.app/mcp", headers: {}, enabled: false },
  blender: { command: "uvx", args: ["blender-mcp"], env: {}, enabled: true, bot: "painter" },
};
const CLAUDE_CODE = ["claude-code:github", "claude-code:sentry"];

describe("each bot's MCP servers, written down once at the update", () => {
  it("keeps every server a bot gets today: dusk's for it, and on Claude Code the person's Claude Code servers", () => {
    const bots = [
      { id: "painter", engine: "codex" },
      { id: "coder", engine: "claudeAgent" },
      { id: "picky", engine: "claudeAgent", mcpServers: ["notes"] },
      { id: "focused", engine: "codex", mcpServers: ["notes"] },
    ];
    expect(mcpListsToPin(bots, servers, CLAUDE_CODE, (bot) => bot.engine === "claudeAgent")).toEqual([
      { botId: "painter", mcpServers: ["notes", "linear", "blender"] },
      { botId: "coder", mcpServers: ["notes", "linear", ...CLAUDE_CODE] },
      { botId: "picky", mcpServers: ["notes", ...CLAUDE_CODE] },
    ]);
  });

  it("writes them only the first time", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "dusk-mcp-pinned-"));
    const patched: string[] = [];
    const bots = [{ id: "coder" }];
    for (let start = 0; start < 2; start++) {
      pinMcpListsOnce(dataDir, () => mcpListsToPin(bots, servers, CLAUDE_CODE, () => true), (botId) => patched.push(botId));
    }
    expect(patched).toEqual(["coder"]);
  });
});
