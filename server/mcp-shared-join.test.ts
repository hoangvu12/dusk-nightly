import { describe, expect, it } from "vitest";

import { sharedServerJoins } from "./mcp-shared-join.ts";

const notion = { type: "http", url: "https://mcp.notion.com/mcp", headers: {}, enabled: true };
const notes = { command: "npx", args: ["-y", "notes-mcp"], env: {}, enabled: true };

describe("a shared server connected later", () => {
  it("joins every bot whose own selection names servers, so a second bot gets Notion too", () => {
    const bots = [{ id: "a" }, { id: "b", mcpServers: ["notes"] }, { id: "c", mcpServers: ["notes", "notion"] }];
    expect(sharedServerJoins({ notes }, { notes, notion }, bots)).toEqual([{ botId: "b", mcpServers: ["notes", "notion"] }]);
  });

  it("leaves a bot given no servers, a bot's own server and a server that was already there alone", () => {
    const bots = [{ id: "none", mcpServers: [] }, { id: "b", mcpServers: ["notes"] }];
    expect(sharedServerJoins({ notes }, { notes, notion }, [bots[0]!])).toEqual([]);
    expect(sharedServerJoins({ notes }, { notes, mine: { ...notes, bot: "x" } }, bots)).toEqual([]);
    expect(sharedServerJoins({ notes }, { notes, theirs: { ...notion, bot: "x" } }, bots)).toEqual([]);
    expect(sharedServerJoins({ notes, notion: { ...notion, enabled: false } }, { notes, notion }, bots)).toEqual([]);
    expect(sharedServerJoins(undefined, { notion }, bots)).toEqual([{ botId: "b", mcpServers: ["notes", "notion"] }]);
  });
});

describe("a server for one bot", () => {
  const bots = [{ id: "all" }, { id: "none", mcpServers: [] }, { id: "b", mcpServers: ["notes"] }, { id: "c", mcpServers: ["notes"] }];

  it("joins that bot's own selection and no other's, even one that named no servers", () => {
    expect(sharedServerJoins({ notes }, { notes, whatsapp: { ...notes, bot: "b" } }, bots)).toEqual([{ botId: "b", mcpServers: ["notes", "whatsapp"] }]);
    expect(sharedServerJoins({ notes }, { notes, notion: { ...notion, bot: "none" } }, bots)).toEqual([{ botId: "none", mcpServers: ["notion"] }]);
    expect(sharedServerJoins({ notes }, { notes, notion: { ...notion, bot: "all" } }, bots)).toEqual([]);
  });

  it("joins the bot it is moved to, and every bot that has servers when it becomes every bot's", () => {
    expect(sharedServerJoins({ notes, notion }, { notes, notion: { ...notion, bot: "c" } }, [bots[2]!, { id: "c", mcpServers: ["other"] }]))
      .toEqual([{ botId: "c", mcpServers: ["other", "notion"] }]);
    expect(sharedServerJoins({ notes, notion: { ...notion, bot: "b" } }, { notes, notion }, [...bots.slice(0, 2), { id: "b", mcpServers: ["notes", "notion"] }, bots[3]!]))
      .toEqual([{ botId: "c", mcpServers: ["notes", "notion"] }]);
  });
});
