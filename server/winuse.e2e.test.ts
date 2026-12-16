import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { WINUSE_INSTALL } from "../shared/winuse.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SERVER_DIR, "..");
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const DESKTOP_PARENT = pathToFileURL(join(SERVER_DIR, "testing", "desktop-parent.mjs")).href;
const WINUSE_SKILL = '<dusk-skill id="winuse"';
const NOT_INSTALLED = "winuse is not installed here";
const WINDOWS = process.platform === "win32";
const OPEN_PAGE = "open https://example.com in my browser";

interface TestServer {
  appData: string;
  api(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }>;
  botWorkingOn(computer: "local" | null): Promise<{ id: string; threadId: string }>;
  systemPromptFor(bot: { id: string; threadId: string }, text: string): Promise<string>;
  stop(): Promise<void>;
}

const waitFor = async <T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 20_000): Promise<T> => {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    value = await read();
  }
  return value;
};

async function startServer(launchedByApp?: { grant: object }): Promise<TestServer> {
  const home = mkdtempSync(join(tmpdir(), "dusk-this-pc-"));
  const data = join(home, ".duskbot");
  const staticDir = join(home, "static");
  const appData = join(home, "AppData", "Local");
  const dump = join(home, "dump.json");
  const grantFile = join(home, "cua-connection.json");
  mkdirSync(data, { recursive: true });
  mkdirSync(appData, { recursive: true });
  mkdirSync(join(staticDir, "assets"), { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>winuse test</title>");
  writeFileSync(join(staticDir, "assets", "smoke.css"), "body{}");
  if (launchedByApp) writeFileSync(grantFile, JSON.stringify(launchedByApp.grant));
  writeFileSync(join(data, "config.json"), JSON.stringify({
    instances: {
      fake: {
        driver: "claudeAgent", displayName: "Fake", config: { cli: FAKE_CLAUDE },
        environment: { FAKE_CLAUDE_MODE: "happy", FAKE_CLAUDE_DUMP: dump, FAKE_CLAUDE_TOOL_CALLS: "[]" },
      },
    },
  }));
  const port = await freePortBlock([0, 1, 2]);
  const base = `http://127.0.0.1:${port}`;
  let output = "";
  const child: ChildProcess = spawn(process.execPath, [...(launchedByApp ? ["--import", DESKTOP_PARENT] : []), join(SERVER_DIR, "index.ts")], {
    cwd: ROOT,
    env: {
      PATH: dirname(process.execPath),
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: appData,
      DUSK_PORT: String(port),
      DUSK_WEBHOOK_PORT: String(port + 1),
      DUSK_LINK_PORT: String(port + 2),
      DUSK_STATIC_DIR: staticDir,
      ...(launchedByApp ? { DUSK_TEST_DESKTOP_CUA_CONNECTION: grantFile } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout!.on("data", (chunk) => (output += chunk));
  child.stderr!.on("data", (chunk) => (output += chunk));
  const stop = async () => {
    await waitForExit(child, { signal: "SIGTERM" });
    await removeTempDir(home);
  };
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null || Date.now() >= deadline) {
      await stop();
      throw new Error(`server never became healthy (exit ${child.exitCode}): ${output}`);
    }
    try {
      if ((await fetch(`${base}/api/health`)).status === 200) break;
    } catch {
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const botReplies = async (threadId: string): Promise<number> =>
    (await api("GET", `/api/threads/${threadId}/messages`)).body.messages
      .filter((message: { role: string; kind: string }) => message.role === "bot" && message.kind === "text").length;
  return {
    appData,
    api,
    stop,
    async botWorkingOn(computer) {
      const { bot } = (await api("POST", "/api/bots", {
        name: `pc-${computer ?? "auto"}`, title: "Helper", greeting: false, useDefaults: false,
        modelSelection: { instanceId: "fake", model: "claude-sonnet-5" },
      })).body;
      const patched = await api("PATCH", `/api/bots/${bot.id}`, { memoryUpkeep: false, browser: false, computer, acknowledgeLocalAuto: true });
      expect(patched.status, JSON.stringify(patched.body)).toBe(200);
      return bot;
    },
    async systemPromptFor(bot, text) {
      const before = await botReplies(bot.threadId);
      expect((await api("POST", `/api/bots/${bot.id}/messages`, { text })).status).toBeLessThan(300);
      const replies = await waitFor(() => botReplies(bot.threadId), (count) => count > before);
      expect(replies, output).toBeGreaterThan(before);
      return (JSON.parse(readFileSync(dump, "utf8")) as { systemPrompt: string }).systemPrompt;
    },
  };
}

function installWinuse(server: TestServer): string {
  const exe = join(server.appData, "winuse", "winuse.exe");
  mkdirSync(dirname(exe), { recursive: true });
  writeFileSync(exe, "");
  return exe;
}

describe("winuse as this PC's computer, on a server the app did not launch", { timeout: 60_000 }, () => {
  let server: TestServer;
  beforeAll(async () => { server = await startServer(); }, 30_000);
  afterAll(async () => { await server?.stop(); });

  it.runIf(WINDOWS)("gives a bot on This PC or Auto the winuse skill, and says how to install winuse while it is missing", async () => {
    for (const computer of ["local", null] as const) {
      const prompt = await server.systemPromptFor(await server.botWorkingOn(computer), OPEN_PAGE);
      expect(prompt).toContain(WINUSE_SKILL);
      expect(prompt).toContain(NOT_INSTALLED);
      expect(prompt).toContain(WINUSE_INSTALL);
    }
  });

  it.runIf(WINDOWS)("points the bot at the installed winuse once it is there", async () => {
    const exe = installWinuse(server);
    const prompt = await server.systemPromptFor(await server.botWorkingOn("local"), OPEN_PAGE);
    expect(prompt).toContain(WINUSE_SKILL);
    expect(prompt).toContain(`winuse at ${exe}`);
    expect(prompt).not.toContain(NOT_INSTALLED);
  });

  it("tells the app this computer is no place for bots on a server the desktop app did not launch", async () => {
    const config = await server.api("GET", "/api/config");
    expect(config.status).toBe(200);
    expect(config.body.offersThisComputer).toBe(false);
  });

  it.runIf(!WINDOWS)("never gives winuse to a bot off Windows", async () => {
    const prompt = await server.systemPromptFor(await server.botWorkingOn(null), OPEN_PAGE);
    expect(prompt).not.toContain(WINUSE_SKILL);
    expect(prompt).not.toContain("winuse");
  });
});

describe("winuse as this PC's computer, in the app's own server when the app's driver is unavailable", { timeout: 60_000 }, () => {
  let server: TestServer;
  beforeAll(async () => { server = await startServer({ grant: { mode: "unavailable", reason: "cua-driver binary not found" } }); }, 30_000);
  afterAll(async () => { await server?.stop(); });

  it.runIf(WINDOWS)("gives a bot on This PC or Auto the winuse skill, and tells the app whether winuse is installed", async () => {
    expect((await server.api("GET", "/api/config")).body.thisComputerWinuse).toEqual({ installed: false });
    for (const computer of ["local", null] as const) {
      const prompt = await server.systemPromptFor(await server.botWorkingOn(computer), OPEN_PAGE);
      expect(prompt).toContain(WINUSE_SKILL);
      expect(prompt).toContain(NOT_INSTALLED);
      expect(prompt).toContain(WINUSE_INSTALL);
    }
    const exe = installWinuse(server);
    expect((await server.api("GET", "/api/config")).body.thisComputerWinuse).toEqual({ installed: true });
    expect(await server.systemPromptFor(await server.botWorkingOn("local"), OPEN_PAGE)).toContain(`winuse at ${exe}`);
  });

  it.runIf(!WINDOWS)("tells the app nothing about winuse off Windows", async () => {
    const config = await server.api("GET", "/api/config");
    expect(config.status).toBe(200);
    expect(config.body.thisComputerWinuse).toBeUndefined();
  });

  it("offers this computer to the app that launched it", async () => {
    expect((await server.api("GET", "/api/config")).body.offersThisComputer).toBe(true);
  });
});
