import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { launchVerificationServer, runControlDusk, verificationServerEnvironment } from "../../scripts/control-dusk.ts";
import { waitForExit } from "./cleanup.ts";

export const codex = { instanceId: "codex", model: "gpt-fake-default" };
const jsonLines = (path: string): unknown[] => existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];

interface Fixture {
  api: (method: string, path: string, body?: unknown, expectedStatus?: number) => Promise<any>;
  control: (...args: string[]) => Promise<any>;
  limit: (resetsAt: number) => void;
  refuse: (info: Record<string, unknown>) => void;
  lift: () => void;
  claudePrompts: () => unknown[];
  dataDir: string;
  evidence: unknown[];
  restart: () => Promise<void>;
}

export async function withLimitFixture(setup: { recovery?: unknown; secondClaude?: boolean; codex?: false; signedOut?: boolean }, check: (fixture: Fixture) => Promise<void>) {
  const fixture = await launchVerificationServer({});
  const { dataDir, url, logPath } = fixture.info;
  const limitedFile = join(dataDir, "claude-limited.json");
  const promptsFile = join(dataDir, "claude-prompts.jsonl");
  const usageFile = join(dataDir, "plan-usage.json");
  const evidence: unknown[] = [{ url, setup }];
  let server: ChildProcess | undefined;
  const api = async (method: string, path: string, body?: unknown, expectedStatus?: number) => {
    const response = await fetch(url + path, {
      method, headers: { "content-type": "application/json", origin: url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000),
    });
    const result = await response.json();
    const context = `${method} ${path}: ${JSON.stringify(result)}`;
    if (expectedStatus === undefined) expect(response.ok, context).toBe(true);
    else expect(response.status, context).toBe(expectedStatus);
    return result;
  };
  const control = async (...args: string[]) => {
    const result = await runControlDusk([...args, "--url", url]) as any;
    evidence.push({ command: args, result });
    return result;
  };
  try {
    await waitForExit(fixture.child, { signal: "SIGTERM" });
    const configPath = join(dataDir, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.instances.claude.environment = { ...config.instances.claude.environment, FAKE_CLAUDE_LIMITED_FILE: limitedFile, FAKE_CLAUDE_PROMPTS: promptsFile, FAKE_CLAUDE_TOOL_CALLS: "[]",
      ...(setup.signedOut ? { FAKE_CLAUDE_MODE: "not-logged-in" } : {}) };
    if (setup.codex !== false) config.instances.codex = { driver: "codex", config: { cli: fileURLToPath(new URL("./fake-codex-app-server.ts", import.meta.url)) } };
    if (setup.secondClaude) config.instances.claudeWork = { ...config.instances.claude, displayName: "Second Claude sign-in" };
    if (setup.recovery) config.automaticRecovery = setup.recovery;
    writeFileSync(configPath, JSON.stringify(config));

    writeFileSync(usageFile, JSON.stringify({ providers: [] }));
    const start = async () => {
      const log = openSync(logPath, "a", 0o600);
      server = spawn(process.execPath, [
        "--experimental-strip-types", "--import", new URL("./limit-clock-hooks.mjs", import.meta.url).href, fileURLToPath(new URL("../index.ts", import.meta.url)),
      ], {
        cwd: fileURLToPath(new URL("../..", import.meta.url)),
        env: { ...verificationServerEnvironment({}, dataDir, Number(new URL(url).port)), DUSK_TEST_LIMIT_CLOCK: "1", DUSK_TEST_PLAN_USAGE_FILE: usageFile },
        stdio: ["ignore", log, log],
      });
      closeSync(log);
      await expect.poll(async () => {
        try { return (await fetch(url + "/api/health", { signal: AbortSignal.timeout(1_000) })).ok; } catch { return false; }
      }, { timeout: 20_000 }).toBe(true);
      if (setup.codex !== false) await expect.poll(async () => {
        const { instances } = await api("GET", "/api/instances") as { instances: any[] };
        return instances.find((instance) => instance.instanceId === "codex")?.models.options.some((option: any) => option.id === codex.model);
      }, { timeout: 20_000 }).toBe(true);
    };
    await start();

    const { bots } = await api("GET", "/api/bots") as { bots: Array<{ id: string; chiefOfStaff?: boolean }> };
    const starter = bots.find((bot) => bot.chiefOfStaff)!;
    await api("PATCH", `/api/bots/${starter.id}`, { chiefOfStaff: false });
    await check({
      api, control, dataDir, evidence,
      restart: async () => {
        await waitForExit(server, { signal: "SIGTERM" });
        await start();
      },
      limit: (resetsAt) => writeFileSync(limitedFile, JSON.stringify({ status: "rejected", rateLimitType: "five_hour", resetsAt })),
      refuse: (info) => writeFileSync(limitedFile, JSON.stringify(info)),
      lift: () => rmSync(limitedFile, { force: true }),
      claudePrompts: () => jsonLines(promptsFile),
    });
  } finally {
    const evidencePath = `${logPath}.limit-reset.json`;
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    await waitForExit(server, { signal: "SIGTERM" });
    await fixture.close();
    console.info(JSON.stringify({ logPath, evidencePath, fixtureRemoved: !existsSync(dataDir) }));
  }
}

export const messagesOf = async (api: Fixture["api"], threadId: string) => (await api("GET", `/api/threads/${threadId}/messages?limit=200`)).messages as any[];
export const noticeLines = (messages: any[]) => messages.filter((message) => message.tool?.name?.startsWith("notice:")).map((message) => message.tool.name as string);
export const recoveryLines = (messages: any[]) => messages.filter((message) => message.tool?.name?.startsWith("recovery:")).map((message) => message.tool.name as string);
