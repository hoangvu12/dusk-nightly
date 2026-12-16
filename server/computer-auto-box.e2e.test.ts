import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTeamVpsFixture } from "../scripts/testing/team-vps-fixture.ts";
import type { WireComputer } from "../shared/computers.ts";
import { launchRestartableServer, type RestartableServer } from "./testing/restartable-server.ts";
import { startFakeE2b } from "./testing/fake-e2b.ts";
import { vpsContainerName } from "./vps-computer.ts";

const BOX_KEY = `-----BEGIN OPENSSH PRIVATE KEY-----\n${randomBytes(48).toString("base64")}\n-----END OPENSSH PRIVATE KEY-----`;
const E2B_KEY = `e2b_${randomBytes(20).toString("hex")}`;
const STUDIO = "box.example.test";
const ATTIC = "attic.example.test";

type Bot = { id: string; threadId: string };

let box: Awaited<ReturnType<typeof createTeamVpsFixture>>;
let fake: Awaited<ReturnType<typeof startFakeE2b>>;
let server: RestartableServer;
let directory: string;
let sshLog: string;
const ENV_KEYS = ["DUSK_E2B_API_URL", "DUSK_VERIFY_HOME_OUTSIDE", "DUSK_VPS_DESKTOP"] as const;
const envBefore = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${server.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(60_000),
  });
  return { status: response.status, body: await response.json() as T };
}

const container = (botId: string) => readdirSync(box.records).filter((file) => file.endsWith(".json"))
  .map((file) => JSON.parse(readFileSync(join(box.records, file), "utf8")) as { Name: string; State: { Running: boolean } })
  .find((row) => row.Name === `/${vpsContainerName(botId)}`) ?? null;
const sshCalls = () => readFileSync(sshLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { args: string[]; block: string[] });
const desktopCallsTo = (hostName: string, since: number) => sshCalls().slice(since).filter((call) => call.block.includes(`HostName ${hostName}`) && call.args.at(-2)?.startsWith("dusk-auto-"));
const boxIsDown = (hostName: string, down: boolean) => down ? writeFileSync(join(directory, `down-${hostName}`), "") : rmSync(join(directory, `down-${hostName}`), { force: true });
const sandboxesOf = (botId: string) => [...fake.sandboxes.values()]
  .filter((sandbox) => (sandbox.create.metadata as Record<string, string>).duskBot === createHash("sha256").update(botId).digest("hex").slice(0, 16));
const notes = async (threadId: string) => (await api<{ messages: Array<{ kind?: string; tool?: { name: string } }> }>(`/api/threads/${threadId}/messages`)).body.messages
  .filter((line) => line.kind === "activity").map((line) => line.tool?.name);

async function autoBot(name: string): Promise<Bot> {
  const bot = (await api<{ bot: Bot }>("/api/bots", { method: "POST", body: { name } })).body.bot;
  expect((await api(`/api/bots/${bot.id}`, { method: "PATCH", body: { computer: null, browser: false } })).status).toBe(200);
  return bot;
}

async function provision(bot: Bot): Promise<void> {
  const provisioned = await api(`/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} });
  expect(provisioned.status, JSON.stringify(provisioned.body)).toBe(200);
}

async function restart(): Promise<void> {
  await server.stop();
  await server.start();
}

describe.skipIf(process.platform === "win32")("Auto uses the owner's SSH box first", () => {
  beforeAll(async () => {
    box = await createTeamVpsFixture({ missingInitially: true });
    fake = await startFakeE2b({ apiKey: E2B_KEY });
    directory = mkdtempSync(join(tmpdir(), "dusk-auto-box-"));
    const here = join(directory, "bin");
    mkdirSync(here);
    sshLog = join(directory, "ssh.jsonl");
    writeFileSync(sshLog, "");
    symlinkSync(execFileSync("which", ["ssh-keygen"], { encoding: "utf8" }).trim(), join(here, "ssh-keygen"));
    writeFileSync(join(here, "ssh"), `#!${process.execPath}
  const { spawnSync } = require('node:child_process');
  const fs = require('node:fs');
  const args = process.argv.slice(2);
  const config = args.includes('-F') ? args[args.indexOf('-F') + 1] : null;
  const host = args.at(-2);
  const lines = config ? fs.readFileSync(config, 'utf8').split('\\n') : [];
  const start = lines.indexOf('Host ' + host);
  const block = start < 0 ? [] : lines.slice(start + 1, lines.findIndex((line, index) => index > start && line.startsWith('Host '))).map((line) => line.trim()).filter(Boolean);
  fs.appendFileSync(${JSON.stringify(sshLog)}, JSON.stringify({ args, block }) + '\\n');
  if (start < 0) { process.stderr.write('ssh: Could not resolve hostname ' + host); process.exit(255); }
  const hostName = (block.find((line) => line.startsWith('HostName ')) || '').slice('HostName '.length);
  if (fs.existsSync(${JSON.stringify(directory)} + '/down-' + hostName)) { process.stderr.write('ssh: connect to host ' + hostName + ' port 22: Connection refused'); process.exit(255); }
  const env = { ...process.env, PATH: ${JSON.stringify(box.localVm.binDir)} + ':' + process.env.PATH };
  process.exit(spawnSync('/bin/sh', ['-c', args.at(-1)], { stdio: 'inherit', env }).status ?? 1);
  `, { mode: 0o700 });
    Object.assign(process.env, { DUSK_E2B_API_URL: fake.endpoints.apiUrl, DUSK_VERIFY_HOME_OUTSIDE: "1", DUSK_VPS_DESKTOP: "cua" });
    server = await launchRestartableServer({ pathFirst: here });
    expect((await api<{ computer: WireComputer }>("/api/computers", { method: "POST", body: { name: "Studio box", address: `dusk@${STUDIO}`, secret: BOX_KEY } })).status).toBe(201);
    expect((await api<{ computer: WireComputer }>("/api/computers", { method: "POST", body: { name: "Attic box", address: `dusk@${ATTIC}`, secret: BOX_KEY } })).status).toBe(201);
    expect((await api<{ computer: WireComputer }>("/api/computers", { method: "POST", body: { kind: "e2b", name: "E2B", address: "", secret: E2B_KEY } })).status).toBe(201);
  }, 120_000);

  afterAll(async () => {
    await server?.close();
    await fake?.close();
    await box?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
    for (const key of ENV_KEYS) { if (envBefore[key] === undefined) delete process.env[key]; else process.env[key] = envBefore[key]; }
  }, 60_000);

  it("creates an Auto bot's Desktop on the reachable SSH box, and starts no E2B sandbox", async () => {
    const bot = await autoBot("Box first");
    expect(container(bot.id)).toBeNull();

    await provision(bot);
    expect(container(bot.id)).toMatchObject({ State: { Running: true } });
    expect(fake.sandboxes.size).toBe(0);
    expect(desktopCallsTo(STUDIO, 0).length, "the Desktop's Docker commands went to the box under the bot's own host").toBeGreaterThan(0);
    expect((await notes(bot.threadId)).filter((line) => line?.includes("runs on E2B"))).toEqual([]);
  }, 120_000);

  it("checks an Auto bot's computer before its first start without asking ssh for a host no config names", async () => {
    const bot = await autoBot("Checked first");
    const mark = sshCalls().length;
    const checked = await api(`/api/bots/${bot.id}/computer`);
    expect(checked.body).toMatchObject({ container: "missing", problem: "No dusk bot container exists for this bot on the VPS" });
    expect(sshCalls().slice(mark).filter((call) => call.block.length === 0).map((call) => call.args.at(-2))).toEqual([]);

    await provision(bot);
    expect(container(bot.id)).toMatchObject({ State: { Running: true } });
  }, 120_000);

  it("keeps an Auto bot that got E2B while the boxes were down on E2B once they are back, across a restart", async () => {
    boxIsDown(STUDIO, true);
    boxIsDown(ATTIC, true);
    const bot = await autoBot("Stays on E2B");
    await provision(bot);
    const [sandbox] = sandboxesOf(bot.id);
    expect(sandbox).toBeDefined();
    expect(await notes(bot.threadId)).toContain("Studio box can't be reached, so this bot's desktop runs on E2B instead.");

    boxIsDown(STUDIO, false);
    boxIsDown(ATTIC, false);
    for (const when of ["with the boxes back", "after a restart"]) {
      if (when === "after a restart") await restart();
      const mark = sshCalls().length;
      await provision(bot);
      expect([...desktopCallsTo(STUDIO, mark), ...desktopCallsTo(ATTIC, mark)], when).toEqual([]);
      expect(sandboxesOf(bot.id), when).toEqual([sandbox]);
    }
  }, 180_000);

  it("keeps an Auto bot on the box it has a Desktop on when the box before it comes back, across a restart", async () => {
    boxIsDown(STUDIO, true);
    const bot = await autoBot("Stays in the attic");
    let mark = sshCalls().length;
    await provision(bot);
    expect(desktopCallsTo(ATTIC, mark).length).toBeGreaterThan(0);

    boxIsDown(STUDIO, false);
    await restart();
    mark = sshCalls().length;
    await provision(bot);
    expect(desktopCallsTo(STUDIO, mark)).toEqual([]);
    expect(desktopCallsTo(ATTIC, mark).length).toBeGreaterThan(0);
    expect(sandboxesOf(bot.id)).toEqual([]);
  }, 180_000);

  it("moves an Auto bot on E2B to the box when E2B can't make its sandbox, and says so in its chat", async () => {
    boxIsDown(STUDIO, true);
    boxIsDown(ATTIC, true);
    const bot = await autoBot("Out of credit");
    await provision(bot);
    const [sandbox] = sandboxesOf(bot.id);
    expect(sandbox).toBeDefined();

    boxIsDown(STUDIO, false);
    boxIsDown(ATTIC, false);
    fake.sandboxes.delete(sandbox!.id);
    fake.refuseCreates(402, { code: 402, message: "Your team has run out of credits" });
    await restart();
    const mark = sshCalls().length;
    await provision(bot);
    expect(desktopCallsTo(STUDIO, mark).length).toBeGreaterThan(0);
    expect(await notes(bot.threadId)).toContain("E2B can't be used right now, so this bot's desktop runs on Studio box instead.");
  }, 180_000);
});
