import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";
import { availableTools, catalogProfileFromEnv } from "./drivers/agents-catalog.ts";
import { launchRestartableServer } from "./testing/restartable-server.ts";
import { agentsEnv, type McpMount } from "./testing/mounted-mcp.ts";

type Bot = { id: string; threadId: string; computer?: string; tasks: Array<{ threadId: string; surface?: string }> };
type Line = { kind?: string; tool?: { name: string } };

const send = async (url: string, method: string, path: string, body?: unknown) => {
  const response = await fetch(`${url}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() as any };
};

it("moves bots and conversations saved on a Private desktop or the browser to Auto, with one line in each bot's chat", async () => {
  const server = await launchRestartableServer();
  try {
    const make = async (name: string, computer: string) => {
      const bot = (await send(server.url, "POST", "/api/bots", { name })).body.bot as Bot;
      expect((await send(server.url, "PATCH", `/api/bots/${bot.id}`, { computer })).body.bot.computer).toBe(computer);
      return bot;
    };
    const desktop = await make("Desk", "vm");
    const browser = await make("Surfer", "browser");
    const local = await make("Homebody", "local");
    expect((await send(server.url, "PATCH", `/api/bots/${local.id}/tasks/${local.threadId}`, { surface: "vm" })).status).toBe(200);

    await server.stop();
    await server.start();

    const bots = (await send(server.url, "GET", "/api/bots?messages=0")).body.bots as Bot[];
    const after = (bot: Bot) => bots.find((one) => one.id === bot.id)!;
    expect(after(desktop)).not.toHaveProperty("computer");
    expect(after(browser)).not.toHaveProperty("computer");
    expect(after(local).computer).toBe("local");
    expect(after(local).tasks.find((task) => task.threadId === local.threadId)).not.toHaveProperty("surface");
    const notes = async (bot: Bot) => ((await send(server.url, "GET", `/api/threads/${bot.threadId}/messages`)).body.messages as Line[])
      .filter((line) => line.kind === "activity" && line.tool?.name.startsWith("This bot worked ")).map((line) => line.tool!.name);
    expect(await notes(desktop)).toEqual(["This bot worked on the private desktop, which this version of Takodachi doesn't include, so it's now set to auto."]);
    expect(await notes(browser)).toEqual(["This bot worked in the built-in browser, which this version of Takodachi doesn't include, so it's now set to auto."]);
    expect(await notes(local)).toEqual([]);

    await server.stop();
    await server.start();
    expect(await notes(desktop), "said once, not at every start").toHaveLength(1);
  } finally {
    await server.close();
  }
}, 120_000);

it("mounts no browser for a bot's turn and offers it no Private desktop or browser to pick", async () => {
  const fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_MODE: "hang" });
  const dump = fixture.fixtureDumpPath;
  const url = fixture.info.url;
  try {
    expect((await send(url, "GET", "/api/config")).body.features.browser).toBe(false);
    const { bot } = await runControlDusk(["new-bot", "--name", "Picker", "--url", url]) as { bot: Bot };
    await runControlDusk(["send", "--bot", bot.id, "--text", "book me a table for two", "--url", url]);
    await expect.poll(() => existsSync(dump), { timeout: 30_000 }).toBe(true);
    const { mcpConfig, systemPrompt } = JSON.parse(readFileSync(dump, "utf8")) as { mcpConfig: { mcpServers: Record<string, McpMount> }; systemPrompt: string };
    expect(Object.keys(mcpConfig.mcpServers)).not.toContain("browser");
    expect(systemPrompt).not.toContain("agent_browser");
    const token = agentsEnv(mcpConfig.mcpServers.agents).DUSK_COMMS_TOKEN;
    const listed = await fetch(`${url}/api/internal/computer/select`, { headers: { authorization: `Bearer ${token}` } });
    expect(listed.status).toBe(200);
    const surfaces = ((await listed.json()) as { options: Array<{ surface: string }> }).options.map((option) => option.surface);
    expect(surfaces).toContain("cloud");
    expect(surfaces).not.toContain("vm");
    expect(surfaces).not.toContain("browser");
    const picker = availableTools(catalogProfileFromEnv(agentsEnv(mcpConfig.mcpServers.agents))).find((tool) => tool.name === "select_computer");
    expect(JSON.stringify(picker?.inputSchema)).not.toContain("browser");
  } finally {
    await fixture.close();
  }
}, 120_000);
