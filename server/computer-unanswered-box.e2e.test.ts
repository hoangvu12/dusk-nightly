import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { launchRestartableServer, type RestartableServer } from "./testing/restartable-server.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BOX_KEY = `-----BEGIN OPENSSH PRIVATE KEY-----\n${randomBytes(48).toString("base64")}\n-----END OPENSSH PRIVATE KEY-----`;
const BOX = "10.0.0.9";
const envBefore = process.env.DUSK_VERIFY_HOME_OUTSIDE;

let server: RestartableServer;
let directory: string;
let sshLog: string, runtimeLog: string, dumpFile: string, callsFile: string, resultsFile: string;
let bot: { id: string; threadId: string };

async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${server.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(120_000),
  });
  return { status: response.status, body: await response.json() as T };
}

const callsToBox = () => readFileSync(sshLog, "utf8").split("\n").filter(Boolean)
  .map((line) => JSON.parse(line) as { block: string[] }).filter((call) => call.block.includes(`HostName ${BOX}`));
const runtimeCalls = () => readFileSync(runtimeLog, "utf8").split("\n").filter(Boolean);
const toolResults = () => existsSync(resultsFile) ? readFileSync(resultsFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];

async function turn(text: string, calls: unknown[] = [], to = bot) {
  writeFileSync(callsFile, JSON.stringify(calls));
  rmSync(dumpFile, { force: true });
  rmSync(resultsFile, { force: true });
  const before = (await api<{ messages: unknown[] }>(`/api/threads/${to.threadId}/messages`)).body.messages.length;
  expect((await api(`/api/bots/${to.id}/messages`, { method: "POST", body: { text } })).status).toBeLessThan(300);
  let lines: Array<{ role: string; kind: string; text?: string }> = [];
  await expect.poll(async () => {
    lines = (await api<{ messages: typeof lines }>(`/api/threads/${to.threadId}/messages`)).body.messages.slice(before);
    const busy = (await api<{ bots: Array<{ id: string; busy?: boolean }> }>("/api/bots?messages=0")).body.bots.find((one) => one.id === to.id)?.busy;
    return !busy && lines.some((line) => line.role === "bot" && line.kind === "text");
  }, { timeout: 90_000, interval: 100 }).toBe(true);
  return { sent: JSON.parse(readFileSync(dumpFile, "utf8")), lines };
}

async function stopChiefAnsweringFailedCalls() {
  const chief = (await api<{ bots: Array<{ id: string; chiefOfStaff?: boolean }> }>("/api/bots?messages=0")).body.bots.find((one) => one.chiefOfStaff);
  if (chief) expect((await api(`/api/bots/${chief.id}`, { method: "PATCH", body: { chiefOfStaff: false } })).status).toBe(200);
}

async function autoBotOnTheBox(name: string) {
  const made = (await api<{ bot: typeof bot }>("/api/bots", { method: "POST", body: { name, modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } } })).body.bot;
  expect((await api(`/api/bots/${made.id}`, { method: "PATCH", body: { computer: null, browser: false } })).status).toBe(200);
  const before = callsToBox().length;
  await api(`/api/bots/${made.id}/computer/provision`, { method: "POST", body: {} });
  expect(callsToBox().length, "Auto settled this bot on Build box").toBeGreaterThan(before);
  return made;
}

describe.skipIf(process.platform === "win32")("an Auto bot whose SSH computer doesn't answer", () => {
  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "dusk-unanswered-box-"));
    const bin = join(directory, "bin");
    mkdirSync(bin);
    sshLog = join(directory, "ssh.jsonl");
    dumpFile = join(directory, "dump.json");
    callsFile = join(directory, "calls.json");
    resultsFile = join(directory, "results.jsonl");
    runtimeLog = join(directory, "runtime.log");
    writeFileSync(sshLog, "");
    writeFileSync(runtimeLog, "");
    for (const runtime of ["docker", "podman"]) writeFileSync(join(bin, runtime), `#!/bin/sh\necho "${runtime} $*" >> ${JSON.stringify(runtimeLog)}\nexit 1\n`, { mode: 0o700 });
    symlinkSync(execFileSync("which", ["ssh-keygen"], { encoding: "utf8" }).trim(), join(bin, "ssh-keygen"));
    writeFileSync(join(bin, "ssh"), `#!${process.execPath}
  const fs = require('node:fs');
  const args = process.argv.slice(2);
  const config = args.includes('-F') ? args[args.indexOf('-F') + 1] : null;
  const host = args.at(-2);
  const lines = config && fs.existsSync(config) ? fs.readFileSync(config, 'utf8').split('\\n') : [];
  const start = lines.indexOf('Host ' + host);
  const block = start < 0 ? [] : lines.slice(start + 1, lines.findIndex((line, index) => index > start && line.startsWith('Host '))).map((line) => line.trim()).filter(Boolean);
  fs.appendFileSync(${JSON.stringify(sshLog)}, JSON.stringify({ args, block }) + '\\n');
  process.stderr.write('ssh: connect to host ${BOX} port 22: Connection refused');
  process.exit(255);
  `, { mode: 0o700 });
    process.env.DUSK_VERIFY_HOME_OUTSIDE = "1";
    server = await launchRestartableServer({ pathFirst: bin, instances: { claude: {
      driver: "claudeAgent", config: { cli: join(ROOT, "server/testing/fake-claude-cli.ts") },
      environment: { FAKE_CLAUDE_DUMP: dumpFile, FAKE_CLAUDE_TOOL_CALLS_FILE: callsFile, FAKE_CLAUDE_TOOL_RESULTS: resultsFile },
    } } });
    await stopChiefAnsweringFailedCalls();
    expect((await api("/api/computers", { method: "POST", body: { name: "Build box", address: `me@${BOX}`, secret: BOX_KEY } })).status).toBe(201);
    bot = await autoBotOnTheBox("Box bot");
  }, 180_000);

  afterAll(async () => {
    await server?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
    if (envBefore === undefined) delete process.env.DUSK_VERIFY_HOME_OUTSIDE;
    else process.env.DUSK_VERIFY_HOME_OUTSIDE = envBefore;
  }, 60_000);

  it("offers a fresh server's scheduled run the computer's tools without contacting the box", async () => {
    const scheduled = await autoBotOnTheBox("Scheduled bot");
    const before = callsToBox().length;
    writeFileSync(callsFile, JSON.stringify([{ name: "names_only", server: "computer", input: {} }]));
    rmSync(resultsFile, { force: true });
    const { routine } = (await api<{ routine: { id: string } }>("/api/routines", { method: "POST", body: { name: "Morning check", prompt: "Say good morning.", botId: scheduled.id, schedule: { type: "once", at: Date.now() + 1_000 } } })).body;
    await expect.poll(async () => (await api<{ runs: Array<{ routineId: string; status: string }> }>("/api/routines")).body.runs.find((run) => run.routineId === routine.id)?.status,
      { timeout: 90_000, interval: 200 }).toBe("completed");
    writeFileSync(callsFile, "[]");
    expect(existsSync(join(server.dataDir, "vps-computer-tools.json")), "no computer had listed its tools on this server").toBe(false);
    expect(callsToBox().slice(before)).toEqual([]);
    const [listed] = toolResults();
    expect(listed).toMatchObject({ server: "computer", ok: false });
    for (const tool of ["launch_app", "get_window_state", "run_steps"]) expect(String(listed.content)).toContain(tool);
  }, 120_000);

  it("answers hi with the computer's tools offered and the box never contacted", async () => {
    const before = callsToBox().length;
    const { sent } = await turn("hi");
    expect(callsToBox().slice(before)).toEqual([]);
    expect(sent.mcpConfig.mcpServers.computer).toBeDefined();
  }, 120_000);

  it("answers a computer call with the box's can't-be-reached error, and the turn still replies", async () => {
    const { lines } = await turn("take a screenshot", [{ name: "get_screen_size", server: "computer", input: {} }]);
    expect(toolResults()).toMatchObject([{ server: "computer", name: "get_screen_size", ok: false }]);
    expect(JSON.stringify(toolResults()[0].content)).toContain("Build box can't be reached");
    expect(JSON.stringify(lines)).not.toContain("failed to respond");
  }, 120_000);

  it("answers hi for a bot on Off without asking a container runtime or the box", async () => {
    const off = (await api<{ bot: typeof bot }>("/api/bots", { method: "POST", body: { name: "Off bot", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } } })).body.bot;
    expect((await api(`/api/bots/${off.id}`, { method: "PATCH", body: { computer: "off", browser: false } })).status).toBe(200);
    const [runtimeBefore, boxBefore] = [runtimeCalls().length, callsToBox().length];
    const { sent } = await turn("hi", [], off);
    expect(runtimeCalls().slice(runtimeBefore)).toEqual([]);
    expect(callsToBox().slice(boxBefore)).toEqual([]);
    expect(sent.mcpConfig.mcpServers.computer).toBeUndefined();
  }, 120_000);
});
