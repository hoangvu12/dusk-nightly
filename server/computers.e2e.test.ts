import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTeamVpsFixture } from "../scripts/testing/team-vps-fixture.ts";
import type { WireComputer } from "../shared/computers.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";
import { vpsContainerName } from "./vps-computer.ts";

const KEY_BODY = randomBytes(48).toString("base64");
const KEY = `-----BEGIN OPENSSH PRIVATE KEY-----\n${KEY_BODY}\n-----END OPENSSH PRIVATE KEY-----`;
const SETTLE_MS = 20_000;
const TOKEN = `tok_${randomBytes(16).toString("hex")}`;
const PASSWORD = `pass ${randomBytes(12).toString("hex")}`;

type Bot = { id: string; threadId: string; computer?: string; vpsAlias?: string };
type SshCall = { args: string[]; config: string | null; block: string[]; identity: string | null };

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let laptopC: LinkedServer;
let box: Awaited<ReturnType<typeof createTeamVpsFixture>>;
let directory: string;
let sshLog: string;
let loginLog: string;
let computer: WireComputer;
const envBefore = { DUSK_VERIFY_HOME_OUTSIDE: process.env.DUSK_VERIFY_HOME_OUTSIDE, DUSK_VPS_DESKTOP: process.env.DUSK_VPS_DESKTOP };

async function api<T = any>(server: LinkedServer, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${server.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(30_000),
  });
  return { status: response.status, body: await response.json() as T };
}

async function within<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = SETTLE_MS): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const computers = (server: LinkedServer) => api<{ computers: WireComputer[] }>(server, "/api/computers").then((answer) => answer.body.computers);
const bots = (server: LinkedServer) => api<{ bots: Bot[] }>(server, "/api/bots?messages=0").then((answer) => answer.body.bots);
const container = (botId: string) => readdirSync(box.records).filter((file) => file.endsWith(".json"))
  .map((file) => JSON.parse(readFileSync(join(box.records, file), "utf8")) as { Name: string; State: { Running: boolean } })
  .find((row) => row.Name === `/${vpsContainerName(botId)}`) ?? null;
const sshCalls = () => readFileSync(sshLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as SshCall);
const passwordLogins = () => readFileSync(loginLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { to: string; typed: string; command: string });
const callsTo = (server: LinkedServer, alias: string) => sshCalls().filter((call) => call.config?.startsWith(dirname(server.dataDir)) && call.args.at(-2) === alias);

async function neverStored(secret: string): Promise<void> {
  for (const server of [desktopD, serverA, laptopC]) {
    expect(JSON.stringify(await api(server, "/api/computers")).includes(secret)).toBe(false);
    expect(JSON.stringify(await api(server, "/api/saved-secrets")).includes(secret)).toBe(false);
    expect(readFileSync(join(server.dataDir, "computers.json"), "utf8").includes(secret)).toBe(false);
    expect(readFileSync(server.logPath, "utf8").includes(secret), server.logPath).toBe(false);
  }
}

async function botOnBox(server: LinkedServer, name: string): Promise<Bot> {
  const bot = (await api<{ bot: Bot }>(server, "/api/bots", { method: "POST", body: { name } })).body.bot;
  const patched = await api<{ bot: Bot }>(server, `/api/bots/${bot.id}`, { method: "PATCH", body: { computer: "cloud", vpsAlias: computer.alias, browser: false } });
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  return bot;
}

describe.skipIf(process.platform === "win32")("Computers added once", () => {
  beforeAll(async () => {
    box = await createTeamVpsFixture({ missingInitially: true });
    directory = mkdtempSync(join(tmpdir(), "dusk-computers-"));
    const here = join(directory, "bin");
    mkdirSync(here);
    sshLog = join(directory, "ssh.jsonl");
    writeFileSync(sshLog, "");
    loginLog = join(directory, "password-logins.jsonl");
    writeFileSync(loginLog, "");
    writeFileSync(join(here, "ssh"), `#!${process.execPath}
  const { spawn, spawnSync } = require('node:child_process');
  const fs = require('node:fs');
  const args = process.argv.slice(2);
  const config = args.includes('-F') ? args[args.indexOf('-F') + 1] : null;
  const host = args.includes('-N') ? args.at(-1) : args.at(-2);
  const lines = config ? fs.readFileSync(config, 'utf8').split('\\n') : [];
  const start = lines.indexOf('Host ' + host);
  const block = start < 0 ? [] : lines.slice(start + 1, lines.findIndex((line, index) => index > start && line.startsWith('Host '))).map((line) => line.trim()).filter(Boolean);
  const identity = block.find((line) => line.startsWith('IdentityFile ') && line !== 'IdentityFile none');
  fs.appendFileSync(${JSON.stringify(sshLog)}, JSON.stringify({ args, config, block, identity: identity ? fs.readFileSync(JSON.parse(identity.slice(13)), 'utf8') : null }) + '\\n');
  if (args.includes('PubkeyAuthentication=no')) {
    const typed = spawnSync(process.env.SSH_ASKPASS, ['password: '], { encoding: 'utf8' }).stdout.replace(/\\n$/, '');
    fs.appendFileSync(${JSON.stringify(loginLog)}, JSON.stringify({ to: args.at(-2), typed, command: args.at(-1) }) + '\\n');
    if (typed !== ${JSON.stringify(PASSWORD)}) { process.stderr.write('u@box.example.test: Permission denied (password).\\n'); process.exit(255); }
    process.exit(0);
  }
  if (args.includes('-N')) {
    const tunnel = spawn(${JSON.stringify(join(box.localVm.binDir, "ssh"))}, args, { stdio: 'inherit' });
    process.on('SIGTERM', () => tunnel.kill('SIGTERM'));
    tunnel.on('exit', (code) => process.exit(code ?? 0));
  } else {
    const env = { ...process.env, PATH: ${JSON.stringify(box.localVm.binDir)} + ':' + process.env.PATH };
    process.exit(spawnSync('/bin/sh', ['-c', args.at(-1)], { stdio: 'inherit', env }).status ?? 1);
  }
  `, { mode: 0o700 });
    Object.assign(process.env, { DUSK_VERIFY_HOME_OUTSIDE: "1", DUSK_VPS_DESKTOP: "cua" });
    const sshKeygenDir = dirname(execFileSync("which", ["ssh-keygen"], { encoding: "utf8" }).trim());
    linked = await launchLinkedServers(["desktop-d", "server-a", "laptop-c"], { pathFirst: `${here}:${sshKeygenDir}` });
    [desktopD, serverA, laptopC] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
    expect((await api(desktopD, "/api/home", { method: "PUT", body: { home: serverA.id } })).status).toBe(200);
  }, 120_000);

  afterAll(async () => {
    await linked?.close();
    await box?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
    for (const [key, value] of Object.entries(envBefore)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }, 60_000);

  it("refuses an address or a key it can't use", async () => {
    expect((await api(desktopD, "/api/computers", { method: "POST", body: { name: "Bad", address: "box; rm -rf /", secret: KEY } })).status).toBe(400);
    expect((await api(desktopD, "/api/computers", { method: "POST", body: { name: "Bad", address: "box", secret: "ssh-ed25519 AAAA public" } })).status).toBe(400);
    expect(await computers(desktopD)).toEqual([]);
  });

  it("lets a bot on Laptop C use an SSH box added on Desktop D, with nothing set up on Laptop C", async () => {
    const added = await api<{ computer: WireComputer }>(desktopD, "/api/computers", { method: "POST", body: { name: "Studio box", address: "ubuntu@box.example.test:2222", secret: KEY } });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    computer = added.body.computer;
    expect(computer).toMatchObject({ kind: "ssh", name: "Studio box", address: "ubuntu@box.example.test:2222" });
    expect((await api(desktopD, "/api/computers", { method: "POST", body: { name: "studio box", address: "other", secret: KEY } })).status).toBe(409);
    expect(await within(() => computers(laptopC), (list) => list.length > 0)).toEqual([computer]);

    const bot = await botOnBox(laptopC, "Remote worker");
    expect(container(bot.id)).toBeNull();
    const provisioned = await within(() => api(laptopC, `/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} }), (answer) => answer.status === 200);
    expect(provisioned.status, JSON.stringify(provisioned.body)).toBe(200);
    expect(container(bot.id)).toMatchObject({ State: { Running: true } });

    const fromLaptopC = sshCalls().filter((call) => call.config?.startsWith(dirname(laptopC.dataDir)) && call.args.at(-2) === computer.alias);
    expect(fromLaptopC.length).toBeGreaterThan(0);
    for (const call of fromLaptopC) {
      expect(call.block).toEqual(expect.arrayContaining(["HostName box.example.test", "User ubuntu", "Port 2222", "IdentitiesOnly yes"]));
      expect(call.identity).toBe(`${KEY}\n`);
    }
  }, 90_000);

  it("gives ten bots set to that box ten separate Desktops, each created on its first use", async () => {
    const ten = await Promise.all(Array.from({ length: 10 }, (_, index) => botOnBox(laptopC, `Worker ${index + 1}`)));
    for (const bot of ten) {
      expect(container(bot.id), "no Desktop before first use").toBeNull();
      const provisioned = await api(laptopC, `/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} });
      expect(provisioned.status, JSON.stringify(provisioned.body)).toBe(200);
      expect(container(bot.id)).toMatchObject({ State: { Running: true } });
    }
    expect(new Set(ten.map((bot) => container(bot.id)!.Name)).size).toBe(10);
  }, 120_000);

  it("never shows the key again and never writes it to a log", async () => {
    for (const server of [desktopD, serverA, laptopC]) {
      const listed = JSON.stringify(await api(server, "/api/computers"));
      const vault = JSON.stringify(await api(server, "/api/saved-secrets"));
      expect(listed.includes(KEY_BODY)).toBe(false);
      expect(vault.includes(KEY_BODY)).toBe(false);
      expect(readFileSync(server.logPath, "utf8").includes(KEY_BODY), server.logPath).toBe(false);
    }
  });

  it("stops offering a removed box, and puts the bots that used it back on Auto with a note", async () => {
    const bot = (await bots(laptopC)).find((one) => one.vpsAlias === computer.alias)!;
    const removed = await api<{ computers: WireComputer[] }>(desktopD, `/api/computers/${computer.id}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(removed.body.computers).toEqual([]);
    expect(await within(() => computers(laptopC), (list) => list.length === 0)).toEqual([]);

    const after = await within(() => bots(laptopC), (list) => !list.some((one) => one.vpsAlias === computer.alias));
    expect(after.filter((one) => one.vpsAlias === computer.alias)).toEqual([]);
    expect(after.find((one) => one.id === bot.id)).not.toHaveProperty("computer");
    const notes = ((await api<{ messages: Array<{ kind?: string; tool?: { name: string } }> }>(laptopC, `/api/threads/${bot.threadId}/messages`)).body.messages)
      .filter((line) => line.kind === "activity").map((line) => line.tool?.name);
    expect(notes).toContain("Studio box was removed from your computers, so this bot is back on auto.");
    expect((await api(laptopC, `/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} })).status).not.toBe(200);
  }, 60_000);

  it("adds a box that signs in with a token as its user name, keeping the token only in the vault", async () => {
    expect((await api(desktopD, "/api/computers", { method: "POST", body: { login: "token", name: "Token box", address: "ubuntu@box.example.test:2222", secret: TOKEN } })).status).toBe(400);
    const added = await api<{ computer: WireComputer }>(desktopD, "/api/computers", { method: "POST", body: { login: "token", name: "Token box", address: "box.example.test:2222", secret: TOKEN } });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    computer = added.body.computer;
    expect(computer).toMatchObject({ kind: "ssh", name: "Token box", address: "box.example.test:2222" });
    await within(() => computers(laptopC), (list) => list.some((one) => one.id === computer.id));

    const bot = await botOnBox(laptopC, "Token worker");
    const provisioned = await within(() => api(laptopC, `/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} }), (answer) => answer.status === 200);
    expect(provisioned.status, JSON.stringify(provisioned.body)).toBe(200);
    expect(container(bot.id)).toMatchObject({ State: { Running: true } });
    const calls = callsTo(laptopC, computer.alias);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.block).toEqual(expect.arrayContaining(["HostName box.example.test", `User ${TOKEN}`, "IdentityFile none", "Port 2222"]));
      expect(call.identity).toBeNull();
    }
    await neverStored(TOKEN);
  }, 90_000);

  it("adds a box that signs in with a password by installing a key of its own there once", async () => {
    const refused = await api<{ error: string }>(desktopD, "/api/computers", { method: "POST", body: { login: "password", name: "Password box", address: "u@box.example.test", secret: "wrong" } });
    expect(refused).toMatchObject({ status: 400, body: { error: "The box refused that user name and password." } });
    const added = await api<{ computer: WireComputer }>(desktopD, "/api/computers", { method: "POST", body: { login: "password", name: "Password box", address: "u@box.example.test", secret: PASSWORD } });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    computer = added.body.computer;
    const login = passwordLogins().at(-1)!;
    expect(login).toMatchObject({ to: "u@box.example.test", typed: PASSWORD });
    const installed = /ssh-ed25519 [A-Za-z0-9+/=]+/.exec(login.command)?.[0];
    expect(installed).toBeDefined();
    expect(sshCalls().some((call) => call.args.some((arg) => arg.includes(PASSWORD)))).toBe(false);
    await within(() => computers(laptopC), (list) => list.some((one) => one.id === computer.id));

    const bot = await botOnBox(laptopC, "Password worker");
    const provisioned = await within(() => api(laptopC, `/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} }), (answer) => answer.status === 200);
    expect(provisioned.status, JSON.stringify(provisioned.body)).toBe(200);
    const calls = callsTo(laptopC, computer.alias);
    expect(calls.length).toBeGreaterThan(0);
    const keyFile = join(directory, "password-box-key");
    writeFileSync(keyFile, calls[0]!.identity!, { mode: 0o600 });
    expect(execFileSync("ssh-keygen", ["-y", "-f", keyFile], { encoding: "utf8" })).toContain(installed);
    for (const call of calls) expect(call.block).toEqual(expect.arrayContaining(["User u", "IdentitiesOnly yes"]));
    await neverStored(PASSWORD);
  }, 90_000);
});
