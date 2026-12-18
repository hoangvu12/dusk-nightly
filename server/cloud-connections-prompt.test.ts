import { describe, expect, it } from "vitest";

import { createConnectionPrompt, type ConnectionPromptSources } from "./cloud-connections-prompt.ts";
import type { McpAuthState } from "./mcp-oauth.ts";

const ORIGIN = "https://dusk-u-1.fly.dev";
const SERVERS = {
  dodo: { command: "npx", args: ["-y", "dodopayments-mcp"], env: {}, enabled: true },
  linear: { type: "http", url: "https://mcp.linear.app/sse", headers: {}, enabled: true },
  jira: { type: "http", url: "https://mcp.atlassian.com/v1/sse", headers: {}, oauth: { clientId: "c" }, enabled: true },
  notes: { type: "http", url: "http://127.0.0.1:9/mcp", headers: {}, enabled: true, runsOn: { environmentId: "env-1", label: "Milind's MacBook" } },
  off: { type: "http", url: "https://mcp.off.example/mcp", headers: {}, enabled: false },
};

function sources(auth: Record<string, McpAuthState> = {}, connected: Record<string, boolean> = {}): ConnectionPromptSources & { reads: string[][] } {
  const reads: string[][] = [];
  return {
    reads,
    mcpServers: () => SERVERS,
    mcpAuth: (name) => auth[name] ?? "none",
    composioConnected: async (slugs) => { reads.push(slugs); return Object.fromEntries(slugs.map((slug) => [slug, connected[slug] === true])); },
  };
}

describe("what a bot on My Cloud is told about connections that need the person", () => {
  it("a server to sign in to, with its link, and one that runs on the person's computer, only of those the bot uses", async () => {
    const prompt = createConnectionPrompt(sources({ linear: "needs-sign-in", jira: "none", off: "needs-sign-in" }), ORIGIN);
    expect(await prompt({ id: "kiwi" })).toBe(
      " Not connected on My Cloud yet: linear (sign in here: https://dusk-u-1.fly.dev/?connect=mcp%3Alinear); jira (sign in here: https://dusk-u-1.fly.dev/?connect=mcp%3Ajira)."
      + " When a task needs one, say in plain words that it needs the person once on My Cloud and give its link; do not try another way."
      + " Runs only on the person's computer Milind's MacBook, not on My Cloud: notes (it uses files or an address only Milind's MacBook has). It worked there before the bots moved here. If a task needs one, tell the person in plain words that it stayed on Milind's MacBook and why, not that it was never set up, and do not write your own replacement.");
    expect(await prompt({ id: "kiwi", mcpServers: ["dodo", "notes"] })).toBe(" Runs only on the person's computer Milind's MacBook, not on My Cloud: notes (it uses files or an address only Milind's MacBook has). It worked there before the bots moved here. If a task needs one, tell the person in plain words that it stayed on Milind's MacBook and why, not that it was never set up, and do not write your own replacement.");
    expect(await prompt({ id: "kiwi", mcpServers: ["dodo", "off"] })).toBe("");
  });

  it("says nothing to a bot of another bot's own server", async () => {
    const servers = {
      linear: { ...SERVERS.linear, bot: "frost" },
      notes: { ...SERVERS.notes, bot: "frost" },
    };
    const prompt = createConnectionPrompt({ ...sources({ linear: "needs-sign-in" }), mcpServers: () => servers }, ORIGIN);
    expect(await prompt({ id: "lead" })).toBe("");
    expect(await prompt({ id: "frost" })).toContain("linear (sign in here:");
    expect(await prompt({ id: "frost" })).toContain("Runs only on the person's computer Milind's MacBook, not on My Cloud: notes");
  });

  it("says nothing of a server signed in here, or one that needs no sign-in", async () => {
    const prompt = createConnectionPrompt(sources({ linear: "signed-in", jira: "signed-in" }), ORIGIN);
    expect(await prompt({ id: "kiwi", mcpServers: ["dodo", "linear", "jira"] })).toBe("");
  });

  it("connected apps assigned to the bot but not connected here, read as the turn starts, so the turn after a connect knows", async () => {
    const connected = { gmail: false, slack: true };
    const source = sources({}, connected);
    const prompt = createConnectionPrompt(source, ORIGIN);
    const bot = { id: "kiwi", mcpServers: [], connectorTools: { gmail: { tools: "*" as const }, slack: { tools: "*" as const } } };
    expect(await prompt(bot)).toContain(" Assigned to this bot but not connected on My Cloud yet: Gmail. When a task needs one, call COMPOSIO_MANAGE_CONNECTIONS for it,"
      + " which shows the person a card to connect it, and end the turn.");
    connected.gmail = true;
    expect(await prompt(bot)).toBe("");
    expect(source.reads).toEqual([["gmail", "slack"], ["gmail"]]);
    expect(await prompt({ ...bot, composio: false })).not.toContain("Gmail");
  });

  it("a connected-apps read that failed is not tried again on every turn", async () => {
    let asked = 0;
    const prompt = createConnectionPrompt({ ...sources(), composioConnected: async () => { asked++; throw new Error("The connected-apps service is unavailable."); } }, ORIGIN);
    const bot = { id: "kiwi", mcpServers: [], connectorTools: { gmail: { tools: "*" as const } } };
    expect(await prompt(bot)).toBe("");
    expect(await prompt(bot)).toBe("");
    expect(asked).toBe(1);
  });

  it("once its bots moved here, each bot knows what stayed on the computer they came from, and nobody is told before", async () => {
    const quiet = { mcpServers: () => ({}), mcpAuth: () => "none" as const, composioConnected: async () => ({}) };
    expect(await createConnectionPrompt({ ...quiet, movedFrom: () => null }, ORIGIN)({ id: "kiwi" })).toBe("");
    const line = await createConnectionPrompt({ ...quiet, movedFrom: () => "MacBook Air" }, ORIGIN)({ id: "kiwi" });
    expect(line).toContain("You moved to My Cloud from the person's computer MacBook Air");
    expect(line).toContain("passkeys");
    expect(line).toContain("say in plain words that it stayed there");
  });
});

describe("what a bot on the person's own computer is told about connections that are not working right now", () => {
  it("names a signed-out server and an assigned app that is not connected, with no link and nothing about a move", async () => {
    const source = sources({ linear: "needs-sign-in", jira: "signed-in" }, { gmail: false, slack: true });
    const prompt = createConnectionPrompt(source, null);
    const bot = { id: "kiwi", connectorTools: { gmail: { tools: "*" as const }, slack: { tools: "*" as const } } };
    const line = await prompt(bot);
    expect(line).toContain(" Signed out right now: the MCP server linear. When a task needs one, tell the person in one line to sign in to it in dusk bot's Apps; do not try its tools until then.");
    expect(line).toContain(" Assigned to this bot but not connected right now: Gmail. Do not offer or try their tools;");
    expect(line).not.toMatch(/My Cloud|Milind|connect=/);
  });
});
