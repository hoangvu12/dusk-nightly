import { describe, expect, it } from "vitest";
import { agentsServerEnv, type AgentsConversation } from "../agents-turn.ts";
import { availableTools, catalogProfileFromEnv } from "./agents-catalog.ts";
import { AGENTS_MCP_ENV } from "./agents-mcp-env.ts";

const conversation: AgentsConversation = {
  threadId: "thread", bot: { id: "bot" }, room: false, teamComputer: false,
  host: { skillAuthoring: false, cloudHome: false, team: false, voiceNotes: false, x: false, research: false },
};

function places(browser: boolean) {
  const env = agentsServerEnv({ ...conversation, host: { ...conversation.host, browser } },
    { generation: "turn", depth: 0, skillAuthoring: false }, () => "fixture-capability", "http://127.0.0.1:9");
  const picker = availableTools(catalogProfileFromEnv(env)).find((tool) => tool.name === "select_computer")!;
  return (picker.inputSchema as { properties: { surface: { enum: string[]; description: string } } }).properties.surface;
}

describe("select_computer's places", () => {
  it("offers the built-in browser only when the server has it on", () => {
    expect(places(true).enum).toEqual(["auto", "cloud", "local", "browser"]);
    expect(places(true).description).toContain("browser = built-in browser");
    expect(places(false).enum).toEqual(["auto", "cloud", "local"]);
    expect(places(false).description).not.toContain("browser");
    expect(AGENTS_MCP_ENV).toContain("DUSK_BUILT_IN_BROWSER");
  });
});
