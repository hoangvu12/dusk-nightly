import { describe, expect, it } from "vitest";

import { botMcpListError } from "./claude-code-mcp.ts";

describe("a bot's MCP server list", () => {
  it("takes dusk server names and the person's Claude Code servers by their list key", () => {
    expect(botMcpListError(["notes", "claude-code:github", "claude-code:my.server_2"])).toBeNull();
  });

  it("refuses anything else", () => {
    for (const listed of [[""], ["bad.name"], ["agents"], [1], [null], ["claude-code:"], ["claude-code:bad name"]]) {
      expect(botMcpListError(listed), JSON.stringify(listed)).toBe("mcpServers must be a list of server names, or null");
    }
  });

  it("caps the dusk servers at 20, while Claude Code servers do not count toward it", () => {
    const dusk = Array.from({ length: 20 }, (_, i) => `server-${i}`);
    const claudeCode = Array.from({ length: 30 }, (_, i) => `claude-code:tool-${i}`);
    expect(botMcpListError([...dusk, ...claudeCode])).toBeNull();
    expect(botMcpListError([...dusk, "server-20"])).toBe("Select at most 20 MCP servers added in dusk bot.");
  });
});
