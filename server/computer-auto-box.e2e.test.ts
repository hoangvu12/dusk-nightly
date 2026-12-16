import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

describe.skipIf(process.platform === "win32")("Auto uses the owner's SSH box first", () => {
  beforeAll(async () => {
    box = await createTeamVpsFixture({ missingInitially: true });
    fake = await startFakeE2b({ apiKey: E2B_KEY });
    directory = mkdtempSync(join(tmpdir(), "dusk-auto-box-"));
    const here = join(directory, "bin");
    mkdirSync(here);
    sshLog = join(directory, "ssh.jsonl");
    writeFileSync(sshLog, "");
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
  const env = { ...process.env, PATH: ${JSON.stringify(box.localVm.binDir)} + ':' + process.env.PATH };
  process.exit(spawnSync('/bin/sh', ['-c', args.at(-1)], { stdio: 'inherit', env }).status ?? 1);
  `, { mode: 0o700 });
    Object.assign(process.env, { DUSK_E2B_API_URL: fake.endpoints.apiUrl, DUSK_VERIFY_HOME_OUTSIDE: "1", DUSK_VPS_DESKTOP: "cua" });
    server = await launchRestartableServer({ pathFirst: here });
    expect((await api<{ computer: WireComputer }>("/api/computers", { method: "POST", body: { name: "Studio box", address: "dusk@box.example.test", secret: BOX_KEY } })).status).toBe(201);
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
    const bot = (await api<{ bot: { id: string; threadId: string } }>("/api/bots", { method: "POST", body: { name: "Box first" } })).body.bot;
    expect((await api(`/api/bots/${bot.id}`, { method: "PATCH", body: { computer: null, browser: false } })).status).toBe(200);
    expect(container(bot.id)).toBeNull();

    const provisioned = await api(`/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} });
    expect(provisioned.status, JSON.stringify(provisioned.body)).toBe(200);
    expect(container(bot.id)).toMatchObject({ State: { Running: true } });
    expect(fake.sandboxes.size).toBe(0);
    const toBox = sshCalls().filter((call) => call.block.includes("HostName box.example.test") && call.args.at(-2)?.startsWith("dusk-auto-"));
    expect(toBox.length, "the Desktop's Docker commands went to the box under the bot's own host").toBeGreaterThan(0);
    const messages = (await api<{ messages: Array<{ kind?: string; tool?: { name: string } }> }>(`/api/threads/${bot.threadId}/messages`)).body.messages;
    expect(messages.filter((line) => line.kind === "activity" && line.tool?.name.includes("runs on E2B"))).toEqual([]);
  }, 120_000);
});
