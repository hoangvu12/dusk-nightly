import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { OFFLINE_WITHIN_MS } from "./device-link/link.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { launchLinkedServers, recentlyOfflineError, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const windows = process.platform === "win32";
const ENV_KEYS = ["FAKE_CLAUDE_MCP_TOOLS_FILE", "FAKE_CLAUDE_REPLIES"] as const;
const before = ENV_KEYS.map((key) => process.env[key]);
const scratch = mkdtempSync(join(tmpdir(), "dusk-run-command-"));
const toolsFile = join(scratch, "tools.json");

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;

interface Card { title: string; subtitle: string; tool?: string; requestId?: string; answered?: string }
interface Row { tool?: { name: string; ok?: boolean; output?: string }; card?: Card }

async function api<T>(server: LinkedServer, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return JSON.parse(text) as T;
}

async function newBot(name: string, approvalMode: "ask" | "full"): Promise<{ id: string; threadId: string }> {
  return (await api<{ bot: { id: string; threadId: string } }>(desktopD, "POST", "/api/bots", { name, settings: { approvalMode } })).bot;
}

const rows = async (threadId: string): Promise<Row[]> => (await api<{ messages: Row[] }>(desktopD, "GET", `/api/threads/${threadId}/messages?limit=200`)).messages;
const commandRows = async (threadId: string) => (await rows(threadId)).flatMap((row) => (row.tool?.name.endsWith("run_command") && row.tool.ok !== undefined ? [row.tool] : []));
const openCards = async (threadId: string) => (await rows(threadId)).flatMap((row) => (row.card?.tool === "run_command" && !row.card.answered ? [row.card] : []));

async function runCommand(bot: { id: string; threadId: string }, args: Record<string, unknown>, whileWaiting?: () => Promise<void>): Promise<{ ok: boolean; text: string }> {
  writeFileSync(toolsFile, JSON.stringify([{ server: "agents", tool: "run_command", arguments: args }]));
  const count = (await commandRows(bot.threadId)).length;
  await api(desktopD, "POST", `/api/bots/${bot.id}/messages`, { text: "Run it." });
  await whileWaiting?.();
  await expect.poll(async () => (await commandRows(bot.threadId)).length, { timeout: 90_000 }).toBe(count + 1);
  await runControlDusk(["wait", "--bot", bot.id, "--timeout", "60", "--url", desktopD.url]);
  const row = (await commandRows(bot.threadId))[count]!;
  return { ok: row.ok === true, text: (JSON.parse(row.output ?? "[]") as Array<{ text: string }>).map((part) => part.text).join("\n") };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

beforeAll(async () => {
  writeFileSync(toolsFile, "[]");
  process.env.FAKE_CLAUDE_MCP_TOOLS_FILE = toolsFile;
  process.env.FAKE_CLAUDE_REPLIES = JSON.stringify(["Done."]);
  linked = await launchLinkedServers(["desktop-d", "server-a"]);
  [desktopD, serverA] = linked.servers as [LinkedServer, LinkedServer];
}, 120_000);

afterAll(async () => {
  await linked?.close();
  ENV_KEYS.forEach((key, index) => { if (before[index] === undefined) delete process.env[key]; else process.env[key] = before[index]; });
  await removeTempDir(scratch);
}, 60_000);

describe("run_command on another Device", () => {
  it("runs on B in B's own shell, from B's home, and returns B's output and exit code, without asking at Full access", async () => {
    const bot = await newBot("Runner", "full");
    const command = windows
      ? "(Get-Location).Path; $PSVersionTable.PSEdition; [Console]::Error.WriteLine('oops'); exit 3"
      : "pwd; echo $0; echo oops >&2; exit 3";
    const result = await runCommand(bot, { device: "server-a", command });
    expect(result.ok).toBe(false);
    const [first, , where, shell, , ...stderr] = result.text.split("\n");
    expect(first).toBe("Ran on server-a: exit code 3");
    expect(where!.toLowerCase()).toContain(serverA.dataDir.toLowerCase());
    expect(where!.toLowerCase()).not.toContain(desktopD.dataDir.toLowerCase());
    expect(shell).toMatch(windows ? /^(Desktop|Core)$/ : /^\/.*sh$/);
    expect(stderr).toContain("oops");
    expect(await openCards(bot.threadId)).toEqual([]);
  }, 120_000);

  it("stops a command over its timeout with everything it started, and says it timed out", async () => {
    const bot = await newBot("Timer", "full");
    const pidFile = join(scratch, "child.pid");
    const command = windows
      ? `$child = Start-Process -PassThru -WindowStyle Hidden -FilePath "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -ArgumentList '-NoProfile','-Command','Start-Sleep 300'; Set-Content -LiteralPath '${pidFile}' $child.Id; Start-Sleep 300`
      : `node -e 'setTimeout(() => {}, 300000)' & echo $! > '${pidFile}'; wait`;
    const result = await runCommand(bot, { device: serverA.id, command, timeout_seconds: 5 });
    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/^Stopped on server-a: the command ran past its 5-second limit, so it and everything it started were stopped\.(\n|$)/);
    const child = Number(readFileSync(pidFile, "utf8").trim());
    await expect.poll(() => alive(child), { timeout: 10_000 }).toBe(false);
  }, 120_000);

  it("asks the person first at Ask, showing the Device and the exact command, and runs only once allowed", async () => {
    const bot = await newBot("Asker", "ask");
    const marker = join(scratch, "allowed.txt");
    const command = windows ? `Set-Content -LiteralPath '${marker}' yes; Write-Output ran` : `echo yes > '${marker}'; echo ran`;
    const answer = (behavior: "allow" | "deny") => async () => {
      await expect.poll(async () => (await openCards(bot.threadId)).length, { timeout: 60_000 }).toBe(1);
      const [card] = await openCards(bot.threadId);
      expect(card).toMatchObject({ title: "server-a", subtitle: command });
      expect(existsSync(marker)).toBe(false);
      await api(desktopD, "POST", `/api/threads/${bot.threadId}/respond`, { requestId: card!.requestId, behavior });
    };

    expect(await runCommand(bot, { device: "server-a", command }, answer("deny")))
      .toEqual({ ok: false, text: "The person did not allow running this on server-a, so it did not run." });
    expect(existsSync(marker)).toBe(false);

    const allowed = await runCommand(bot, { device: "server-a", command }, answer("allow"));
    expect(allowed.ok).toBe(true);
    expect(allowed.text).toMatch(/^Ran on server-a: exit code 0\n--- stdout ---\nran(\n--- stderr ---\n|$)/);
    expect(readFileSync(marker, "utf8").trim()).toBe("yes");
  }, 180_000);

  it("refuses an offline Device by name", async () => {
    const bot = await newBot("Sleeper", "full");
    await serverA.stop();
    await expect.poll(async () => (await api<DevicesView>(desktopD, "GET", "/api/devices")).devices.find((device) => device.id === serverA.id)?.online, { timeout: OFFLINE_WITHIN_MS + 2_000 }).toBe(false);
    expect(await runCommand(bot, { device: "server-a", command: "hostname" }))
      .toEqual({ ok: false, text: expect.stringMatching(recentlyOfflineError("server-a", ". Online now: desktop-d (this device).")) });
  }, 120_000);
});
