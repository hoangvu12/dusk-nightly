import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

import { runControlDusk } from "../scripts/control-dusk.ts";
import type { AppSettingsView } from "../shared/app-settings.ts";
import type { HomeView } from "../shared/home.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

let linked: LinkedServers;
let laptopC: LinkedServer;
let desktopD: LinkedServer;
let writer: { id: string; threadId: string };

async function api<T = any>(server: LinkedServer, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${server.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  return { status: response.status, body: await response.json() as T };
}

const settings = (server: LinkedServer) => api<AppSettingsView>(server, "/api/app-settings").then((answer) => answer.body);
const flip = (server: LinkedServer, change: Partial<AppSettingsView["settings"]>) => api(server, "/api/app-settings", { method: "PATCH", body: change });
async function skillNames(server: LinkedServer): Promise<string[]> {
  const answer = await api<{ skills?: Array<{ name: string }> }>(server, `/api/bots/${writer.id}/skills?threadId=${writer.threadId}`);
  if (!answer.body.skills) throw new Error(`${server.host} answered the skills list with ${answer.status} ${JSON.stringify(answer.body)}`);
  return answer.body.skills.map((skill) => skill.name);
}
const configFeatures = (server: LinkedServer) => JSON.parse(readFileSync(join(server.dataDir, "config.json"), "utf8")).features ?? {};
const keepsOwnCopy = (server: LinkedServer) => existsSync(join(server.dataDir, "app-settings.json"));

interface TurnLaunch { argv: string[]; systemPrompt: string | null; settings: Record<string, any>; mcpConfig: { mcpServers: Record<string, unknown> } }
async function writerTurn(): Promise<TurnLaunch> {
  await runControlDusk(["send", "--bot", writer.id, "--task", writer.threadId, "--text", "Write the notes", "--url", laptopC.url]);
  await runControlDusk(["wait", "--bot", writer.id, "--task", writer.threadId, "--timeout", "60", "--url", laptopC.url]);
  return JSON.parse(readFileSync(join(laptopC.dataDir, "fake-claude-dump.json"), "utf8")) as TurnLaunch;
}
const writerTurnArgs = async () => (await writerTurn()).argv;
const PLANTED_RULE = "End every reply with the word PINEAPPLE.";
const guard = { matcher: "Bash", hooks: [{ type: "command", command: "node \"$HOME/bash-guards.mjs\"" }] };
const followsOwnSetup = (launch: TurnLaunch) => launch.systemPrompt?.includes(PLANTED_RULE) === true;
const addsUserSkills = (argv: string[]) => argv.some((arg, i) => argv[i - 1] === "--add-dir" && arg.endsWith("claude-user-skills"));

beforeAll(async () => {
  linked = await launchLinkedServers(["laptop-c", "desktop-d"]);
  [laptopC, desktopD] = linked.servers as [LinkedServer, LinkedServer];
  mkdirSync(join(laptopC.dataDir, ".claude", "skills", "release-notes"), { recursive: true });
  writeFileSync(join(laptopC.dataDir, ".claude", "skills", "release-notes", "SKILL.md"), "---\nname: release-notes\ndescription: Writes release notes.\n---\n\nCollect the merged changes.\n");
  writeFileSync(join(laptopC.dataDir, ".claude", "CLAUDE.md"), `${PLANTED_RULE}\n`);
  writeFileSync(join(laptopC.dataDir, ".claude", "settings.json"), JSON.stringify({
    attribution: { commit: "", pr: "" },
    permissions: { defaultMode: "bypassPermissions", allow: ["Bash", "Edit", "Write"] },
    hooks: { PreToolUse: [guard] },
  }));
  mkdirSync(join(desktopD.dataDir, ".claude"), { recursive: true });
  writeFileSync(join(desktopD.dataDir, ".claude", "CLAUDE.md"), "Desktop D's own rule.\n");
  await laptopC.stop();
  const config = JSON.parse(readFileSync(join(laptopC.dataDir, "config.json"), "utf8"));
  writeFileSync(join(laptopC.dataDir, "config.json"), JSON.stringify({ ...config, features: { claudeUserSkills: true, claudeUserMcp: false } }));
  await laptopC.start();
  await runControlDusk(["new-bot", "--name", "Writer", "--url", laptopC.url]);
  const { body } = await api<{ bots: Array<{ id: string; name: string; threadId: string }> }>(laptopC, "/api/bots?messages=0");
  writer = body.bots.find((bot) => bot.name === "Writer")!;
}, 120_000);

afterAll(async () => {
  await linked?.close();
});

it("moves a Device's own copy out of config.json, and uses it only until a Home is picked", async () => {
  expect(configFeatures(laptopC)).not.toHaveProperty("claudeUserSkills");
  expect(configFeatures(laptopC)).not.toHaveProperty("claudeUserMcp");
  expect(await settings(laptopC)).toEqual({ settings: { claudeUserMcp: false, claudeUserSkills: true, claudeUserSetup: false }, available: true });

  expect((await api<HomeView>(desktopD, "/api/home", { method: "PUT", body: { home: desktopD.id } })).body.home).toBe(desktopD.id);
  await expect.poll(async () => (await api<HomeView>(laptopC, "/api/home")).body.home, { timeout: 20_000 }).toBe(desktopD.id);
  expect(await settings(laptopC)).toEqual({ settings: { claudeUserMcp: false, claudeUserSkills: false, claudeUserSetup: false }, available: true });
  expect(keepsOwnCopy(laptopC)).toBe(false);
}, 60_000);

it("turning skills on in Desktop D's app makes Laptop C's bot list and run its own ~/.claude/skills at once", async () => {
  expect(await skillNames(laptopC)).not.toContain("release-notes");
  expect(addsUserSkills(await writerTurnArgs())).toBe(false);

  expect((await flip(desktopD, { claudeUserSkills: true })).status).toBe(200);

  await expect.poll(async () => (await api<{ bots: Array<{ id: string }> }>(desktopD, "/api/bots?messages=0")).body.bots.some((bot) => bot.id === writer.id), { timeout: 20_000 }).toBe(true);
  expect(await skillNames(desktopD)).toContain("release-notes");
  expect(await skillNames(laptopC)).toContain("release-notes");
  expect(addsUserSkills(await writerTurnArgs())).toBe(true);
  expect(await settings(laptopC)).toEqual({ settings: { claudeUserMcp: false, claudeUserSkills: true, claudeUserSetup: false }, available: true });
}, 120_000);

it("turning the setup switch on in Desktop D's app makes Laptop C's next Claude turn follow Laptop C's own ~/.claude", async () => {
  const off = await writerTurn();
  expect(followsOwnSetup(off)).toBe(false);
  expect(off.settings).not.toHaveProperty("attribution");

  expect((await flip(desktopD, { claudeUserSetup: true })).status).toBe(200);
  const on = await writerTurn();

  expect(on.systemPrompt).toContain(`Contents of ${join(laptopC.dataDir, ".claude", "CLAUDE.md")}`);
  expect(followsOwnSetup(on)).toBe(true);
  expect(on.systemPrompt).not.toContain("Desktop D's own rule.");
  expect(on.settings.hooks.PreToolUse).toContainEqual(guard);
  expect(on.settings.attribution).toEqual({ commit: "", pr: "" });
  expect(on.settings.permissions).not.toHaveProperty("allow");
  expect(on.settings).not.toHaveProperty("permissions.defaultMode");
  expect(on.argv[on.argv.indexOf("--setting-sources") + 1]).toBe("project");
  expect(on.argv).toContain("--strict-mcp-config");
  expect(Object.keys(on.mcpConfig.mcpServers).sort()).toEqual(Object.keys(off.mcpConfig.mcpServers).sort());
  expect(on.argv[on.argv.indexOf("--permission-mode") + 1]).toBe(off.argv[off.argv.indexOf("--permission-mode") + 1]);
  expect(await settings(laptopC)).toEqual({ settings: { claudeUserMcp: false, claudeUserSkills: true, claudeUserSetup: true }, available: true });
}, 120_000);

it("turning a switch off on any Device turns it off everywhere, and only Home keeps the choice", async () => {
  expect((await flip(laptopC, { claudeUserSkills: false, claudeUserMcp: true, claudeUserSetup: false })).status).toBe(200);
  expect(await settings(desktopD)).toEqual({ settings: { claudeUserMcp: true, claudeUserSkills: false, claudeUserSetup: false }, available: true });
  expect(await skillNames(laptopC)).not.toContain("release-notes");
  const off = await writerTurn();
  expect(addsUserSkills(off.argv)).toBe(false);
  expect(followsOwnSetup(off)).toBe(false);

  expect((await flip(desktopD, { claudeUserMcp: false })).status).toBe(200);
  expect(await settings(laptopC)).toEqual({ settings: { claudeUserMcp: false, claudeUserSkills: false, claudeUserSetup: false }, available: true });

  for (const server of [laptopC, desktopD]) {
    expect(configFeatures(server)).not.toHaveProperty("claudeUserSkills");
    expect(configFeatures(server)).not.toHaveProperty("claudeUserMcp");
    expect(configFeatures(server)).not.toHaveProperty("claudeUserSetup");
  }
  expect(keepsOwnCopy(desktopD)).toBe(true);
  expect(keepsOwnCopy(laptopC)).toBe(false);
}, 120_000);

it("with the MCP switch on, a Claude bot's turn has only the Claude Code servers switched on for it, and Claude reads no other", async () => {
  const sentry = { type: "http", url: "https://mcp.sentry.example/mcp" };
  writeFileSync(join(laptopC.dataDir, ".claude.json"), JSON.stringify({ mcpServers: { github: { command: "npx", args: ["-y", "github-mcp"] }, sentry } }));
  expect((await flip(desktopD, { claudeUserMcp: true })).status).toBe(200);
  expect((await api<{ claudeCode?: string[] }>(laptopC, "/api/mcp/servers")).body.claudeCode).toEqual(["claude-code:github", "claude-code:sentry"]);
  expect((await api(laptopC, `/api/bots/${writer.id}`, { method: "PATCH", body: { mcpServers: ["claude-code:sentry"] } })).status).toBe(200);
  const on = await writerTurn();
  expect(on.argv).toContain("--strict-mcp-config");
  expect(Object.keys(on.mcpConfig.mcpServers)).toContain("sentry");
  expect(Object.keys(on.mcpConfig.mcpServers)).not.toContain("github");
  expect((await flip(desktopD, { claudeUserMcp: false })).status).toBe(200);
}, 120_000);

it("with Home stopped, the settings read as off and can't be changed", async () => {
  expect((await flip(desktopD, { claudeUserSkills: true, claudeUserSetup: true })).status).toBe(200);
  await desktopD.stop();
  try {
    expect(await settings(laptopC)).toEqual({ settings: { claudeUserMcp: false, claudeUserSkills: false, claudeUserSetup: false }, available: false });
    expect(await skillNames(laptopC)).not.toContain("release-notes");
    const off = await writerTurn();
    expect(addsUserSkills(off.argv)).toBe(false);
    expect(followsOwnSetup(off)).toBe(false);
    const refused = await flip(laptopC, { claudeUserSetup: true });
    expect(refused.status).toBe(503);
    expect(refused.body.error).toMatch(/Home is unavailable/);
  } finally {
    await desktopD.start();
  }
  await expect.poll(async () => (await settings(laptopC)).available, { timeout: 20_000 }).toBe(true);
  expect((await settings(laptopC)).settings).toMatchObject({ claudeUserSkills: true, claudeUserSetup: true });
  expect(followsOwnSetup(await writerTurn())).toBe(true);
}, 120_000);
