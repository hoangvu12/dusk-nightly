import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";
import { WINUSE_INSTALL } from "./winuse.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SERVER_DIR, "..");
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const WINUSE_SKILL = '<dusk-skill id="winuse"';
const NOT_INSTALLED = "winuse is not installed here";
const WINDOWS = process.platform === "win32";

let child: ChildProcess;
let home = "";
let base = "";
let output = "";
let dump = "";
let appData = "";

const api = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};

const waitFor = async <T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 20_000): Promise<T> => {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    value = await read();
  }
  return value;
};

const botReplies = async (threadId: string): Promise<number> =>
  (await api("GET", `/api/threads/${threadId}/messages`)).body.messages
    .filter((message: { role: string; kind: string }) => message.role === "bot" && message.kind === "text").length;

async function botWorkingOn(computer: "local" | null): Promise<{ id: string; threadId: string }> {
  const { bot } = (await api("POST", "/api/bots", {
    name: `pc-${computer ?? "auto"}`, title: "Helper", greeting: false, useDefaults: false,
    modelSelection: { instanceId: "fake", model: "claude-sonnet-5" },
  })).body;
  const patched = await api("PATCH", `/api/bots/${bot.id}`, { memoryUpkeep: false, browser: false, computer, acknowledgeLocalAuto: true });
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  return bot;
}

async function systemPromptFor(bot: { id: string; threadId: string }, text: string): Promise<string> {
  const before = await botReplies(bot.threadId);
  expect((await api("POST", `/api/bots/${bot.id}/messages`, { text })).status).toBeLessThan(300);
  const replies = await waitFor(() => botReplies(bot.threadId), (count) => count > before);
  expect(replies, output).toBeGreaterThan(before);
  return (JSON.parse(readFileSync(dump, "utf8")) as { systemPrompt: string }).systemPrompt;
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "dusk-this-pc-"));
  const data = join(home, ".duskbot");
  const staticDir = join(home, "static");
  appData = join(home, "AppData", "Local");
  mkdirSync(data, { recursive: true });
  mkdirSync(appData, { recursive: true });
  mkdirSync(join(staticDir, "assets"), { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>winuse test</title>");
  writeFileSync(join(staticDir, "assets", "smoke.css"), "body{}");
  dump = join(home, "dump.json");
  writeFileSync(join(data, "config.json"), JSON.stringify({
    instances: {
      fake: {
        driver: "claudeAgent", displayName: "Fake", config: { cli: FAKE_CLAUDE },
        environment: { FAKE_CLAUDE_MODE: "happy", FAKE_CLAUDE_DUMP: dump, FAKE_CLAUDE_TOOL_CALLS: "[]" },
      },
    },
  }));
  const port = await freePortBlock([0, 1]);
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
    cwd: ROOT,
    env: {
      PATH: dirname(process.execPath),
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: appData,
      DUSK_PORT: String(port),
      DUSK_WEBHOOK_PORT: String(port + 1),
      DUSK_STATIC_DIR: staticDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout!.on("data", (chunk) => (output += chunk));
  child.stderr!.on("data", (chunk) => (output += chunk));
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}: ${output}`);
    try {
      if ((await fetch(`${base}/api/health`)).status === 200) break;
    } catch {
    }
    if (Date.now() >= deadline) throw new Error(`server never became healthy: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}, 30_000);

afterAll(async () => {
  if (child) await waitForExit(child, { signal: "SIGTERM" });
  if (home) await removeTempDir(home);
});

describe("winuse as this PC's computer", { timeout: 60_000 }, () => {
  it.runIf(WINDOWS)("gives a bot on This PC or Auto the winuse skill, and says how to install winuse while it is missing", async () => {
    for (const computer of ["local", null] as const) {
      const prompt = await systemPromptFor(await botWorkingOn(computer), "open https://example.com in my browser");
      expect(prompt).toContain(WINUSE_SKILL);
      expect(prompt).toContain(NOT_INSTALLED);
      expect(prompt).toContain(WINUSE_INSTALL);
    }
  });

  it.runIf(WINDOWS)("points the bot at the installed winuse once it is there", async () => {
    const exe = join(appData, "winuse", "winuse.exe");
    mkdirSync(dirname(exe), { recursive: true });
    writeFileSync(exe, "");
    const prompt = await systemPromptFor(await botWorkingOn("local"), "open https://example.com in my browser");
    expect(prompt).toContain(WINUSE_SKILL);
    expect(prompt).toContain(`winuse at ${exe}`);
    expect(prompt).not.toContain(NOT_INSTALLED);
  });

  it("tells the app this computer is no place for bots on a Linux server the desktop app did not launch", async () => {
    const config = await api("GET", "/api/config");
    expect(config.status).toBe(200);
    expect(config.body.offersThisComputer).toBe(process.platform !== "linux");
  });

  it.runIf(!WINDOWS)("never gives winuse to a bot off Windows", async () => {
    const prompt = await systemPromptFor(await botWorkingOn(null), "open https://example.com in my browser");
    expect(prompt).not.toContain(WINUSE_SKILL);
    expect(prompt).not.toContain("winuse");
  });
});
