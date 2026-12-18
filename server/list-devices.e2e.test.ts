import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { OFFLINE_WITHIN_MS } from "./device-link/link.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const ENV_KEYS = ["FAKE_CLAUDE_MCP_TOOLS_FILE", "FAKE_CLAUDE_REPLIES"] as const;
const before = ENV_KEYS.map((key) => process.env[key]);
const scratch = mkdtempSync(join(tmpdir(), "dusk-list-devices-"));
const toolsFile = join(scratch, "tools.json");
const PLATFORM = ({ darwin: "macOS", win32: "Windows", linux: "Linux" } as Record<string, string>)[process.platform] ?? process.platform;

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let laptopC: LinkedServer;

interface Row { tool?: { name: string; ok?: boolean; output?: string } }

async function api<T>(server: LinkedServer, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return JSON.parse(text) as T;
}

const toolRows = async (threadId: string, tool: string) => (await api<{ messages: Row[] }>(desktopD, "GET", `/api/threads/${threadId}/messages?limit=200`)).messages
  .flatMap((row) => (row.tool?.name.endsWith(tool) && row.tool.ok !== undefined ? [row.tool] : []));

async function callTool(bot: { id: string; threadId: string }, tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; text: string }> {
  writeFileSync(toolsFile, JSON.stringify([{ server: "agents", tool, arguments: args }]));
  const count = (await toolRows(bot.threadId, tool)).length;
  await api(desktopD, "POST", `/api/bots/${bot.id}/messages`, { text: "Go." });
  await expect.poll(async () => (await toolRows(bot.threadId, tool)).length, { timeout: 90_000 }).toBeGreaterThan(count);
  await runControlDusk(["wait", "--bot", bot.id, "--timeout", "60", "--url", desktopD.url]);
  const row = (await toolRows(bot.threadId, tool)).at(-1)!;
  return { ok: row.ok === true, text: (JSON.parse(row.output ?? "[]") as Array<{ text: string }>).map((part) => part.text).join("\n") };
}

beforeAll(async () => {
  writeFileSync(toolsFile, "[]");
  process.env.FAKE_CLAUDE_MCP_TOOLS_FILE = toolsFile;
  process.env.FAKE_CLAUDE_REPLIES = JSON.stringify(["Here is what it said."]);
  linked = await launchLinkedServers(["desktop-d", "server-a", "laptop-c"]);
  [desktopD, serverA, laptopC] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
}, 120_000);

afterAll(async () => {
  await linked?.close();
  ENV_KEYS.forEach((key, index) => { if (before[index] === undefined) delete process.env[key]; else process.env[key] = before[index]; });
  await removeTempDir(scratch);
}, 60_000);

describe("list_devices", () => {
  it("lists every Device with its platform, Home, always-on and state, marks the bot's own, says why one can't be reached and when one was last seen, across a restart", async () => {
    const bot = (await api<{ bot: { id: string; threadId: string } }>(desktopD, "POST", "/api/bots", { name: "Scout", settings: { approvalMode: "full" } })).bot;
    await api(desktopD, "PUT", "/api/home", { home: serverA.id });
    expect(await callTool(bot, "list_devices", {})).toEqual({ ok: true, text: [
      `- desktop-d (${PLATFORM}, always on): online, the Device you run on`,
      `- laptop-c (${PLATFORM}, always on): online`,
      `- server-a (${PLATFORM}, Home, always on): online`,
    ].join("\n") });

    await Promise.all([laptopC.stop(), serverA.stopKeepingTailscaleOnline()]);
    const listed = async () => (await api<DevicesView>(desktopD, "GET", "/api/devices")).devices;
    await expect.poll(async () => (await listed()).filter((device) => !device.online).length, { timeout: OFFLINE_WITHIN_MS + 2_000 }).toBe(2);
    const seen = (await listed()).find((device) => device.id === laptopC.id)!.lastSeenAt!;
    expect(Date.now() - Date.parse(seen)).toBeLessThan(60_000);
    const why = `server-a is on, but dusk there can't be reached on port ${linked.linkPort}; its firewall may be blocking it.`;
    expect(await callTool(bot, "list_devices", {})).toEqual({ ok: true, text: [
      `- desktop-d (${PLATFORM}, always on): online, the Device you run on`,
      `- laptop-c (${PLATFORM}, always on): offline (last seen ${seen}, just now)`,
      `- server-a (${PLATFORM}, Home, always on): unreachable: ${why}`,
    ].join("\n") });
    const onlineNow = "Online now: desktop-d (this device).";
    expect(await callTool(bot, "run_command", { device: "server-a", command: "hostname" })).toEqual({ ok: false, text: `${why} ${onlineNow}` });
    expect(await callTool(bot, "run_command", { device: "laptop-c", command: "hostname" })).toEqual({ ok: false, text: `laptop-c is offline (last seen ${seen}, just now). ${onlineNow}` });

    await desktopD.stop();
    await desktopD.start();
    expect((await listed()).find((device) => device.id === laptopC.id)).toMatchObject({ online: false, lastSeenAt: seen });
  }, 240_000);
});
