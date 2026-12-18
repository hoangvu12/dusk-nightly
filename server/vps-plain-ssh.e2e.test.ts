import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { launchVerificationServer, type VerificationServer } from "../scripts/control-dusk.ts";
import { createTeamVpsFixture } from "../scripts/testing/team-vps-fixture.ts";
import { vpsContainerName } from "./vps-computer.ts";

async function harness() {
  const box = await createTeamVpsFixture({ missingInitially: true });
  const directory = mkdtempSync(join(tmpdir(), "dusk-plain-ssh-"));
  const here = join(directory, "here");
  const cooldown = join(directory, "cooldown");
  const createHold = join(directory, "create.hold");
  const sshLog = join(directory, "ssh.jsonl");
  const toolCalls = join(directory, "tool-calls.json");
  mkdirSync(here);
  writeFileSync(sshLog, "");
  writeFileSync(join(here, "ssh"), `#!${process.execPath}
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(sshLog)}, JSON.stringify(args) + '\\n');
if (fs.existsSync(${JSON.stringify(cooldown)})) {
  process.stderr.write('ssh: error machine_cooldown: fixture-vps is in a cooldown\\n');
  process.exit(255);
}
if (fs.existsSync(${JSON.stringify(createHold)}) && args.at(-1).includes("'info' '--format' '{{.MemTotal}}'")) {
  fs.writeFileSync(${JSON.stringify(`${createHold}.started`)}, '');
  while (fs.existsSync(${JSON.stringify(createHold)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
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
  let fixture: VerificationServer;
  try {
    fixture = await launchVerificationServer({ DUSK_TEST_VPS_IDLE_CLOCK: "1", FAKE_CLAUDE_TOOL_CALLS_FILE: toolCalls }, undefined, { ...box.localVm, binDir: here });
  } catch (error) {
    await box.close();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(fixture.info.url + path, {
      method, headers: { "content-type": "application/json", origin: fixture.info.url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
    });
    return { status: response.status, body: await response.json() as any };
  };
  expect((await api("PUT", "/api/config", { vps: { sshAlias: "fixture-vps", mode: "per-bot", idleTimeoutMinutes: 10 } })).status).toBe(200);
  const bot = (await api("POST", "/api/bots", { name: "Plain SSH" })).body.bot as { id: string };
  expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "cloud", browser: false })).status).toBe(200);
  const row = () => readdirSync(box.records).filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(join(box.records, file), "utf8")) as { Id: string; Name: string; State: { Running: boolean } })
    .find((entry) => entry.Name === `/${vpsContainerName(bot.id)}`) ?? null;
  const sshCalls = () => readFileSync(sshLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string[]);
  const boxCommands = () => readFileSync(box.calls, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string[]);
  const script = (calls: unknown[]) => writeFileSync(toolCalls, JSON.stringify(calls));
  return { api, bot, row, cooldown, createHold, sshCalls, boxCommands, script,
    async close() {
      try { await fixture.close(); }
      finally { await box.close(); rmSync(directory, { recursive: true, force: true }); }
    },
  };
}

it.skipIf(process.platform === "win32")("creates, watches, hands over, idles out and wakes a box's Desktop with only ssh on this computer", async () => {
  const h = await harness();
  const idle = () => expect.poll(async () => (await h.api("GET", "/api/bots?messages=0")).body.bots.find((entry: { id: string }) => entry.id === h.bot.id)?.busy, { timeout: 15_000 }).toBe(false);
  try {
    h.script([{ name: "select_computer", server: "agents", input: { surface: "cloud" } }]);
    expect((await h.api("POST", `/api/bots/${h.bot.id}/messages`, { text: "Use your computer to open a page." })).status).toBe(202);
    await expect.poll(() => h.row()?.State.Running, { timeout: 15_000, interval: 25 }).toBe(true);
    const lease = randomUUID();
    expect((await h.api("POST", `/api/bots/${h.bot.id}/computer/control`, { action: "take", controlLeaseId: lease })).body.owned).toBe(true);
    h.script([]);
    await idle();
    const identity = h.row()!.Id;
    expect(h.boxCommands().map((args) => args[0])).toContain("run");
    expect(h.sshCalls().filter((args) => !args.includes("-N")).every((args) => args.at(-2) === "fixture-vps" && args.at(-1)!.startsWith("'docker' "))).toBe(true);

    const preview = await h.api("POST", `/api/bots/${h.bot.id}/computer/screenshot`, {});
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const joined = await h.api("POST", `/api/bots/${h.bot.id}/computer/join`, {});
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    expect(h.sshCalls().some((args) => args.includes("-N") && args.at(-1) === "fixture-vps")).toBe(true);
    expect((await h.api("POST", `/api/bots/${h.bot.id}/computer/control`, { action: "release", controlLeaseId: lease })).body.released).toBe(true);
    await expect.poll(() => h.row()?.State.Running, { timeout: 10_000, interval: 50 }).toBe(false);

    const woken = await h.api("POST", `/api/bots/${h.bot.id}/computer/provision`, {});
    expect(woken.status, JSON.stringify(woken.body)).toBe(200);
    expect(h.row()).toMatchObject({ Id: identity, State: { Running: true } });
    expect(h.boxCommands().filter((args) => ["start", "stop"].includes(args[0]!)).map((args) => args[0]).slice(0, 2)).toEqual(["stop", "start"]);
  } finally { await h.close(); }
}, 60_000);

it.skipIf(process.platform === "win32")("names the box when it is in a cooldown", async () => {
  const h = await harness();
  try {
    writeFileSync(h.cooldown, "");
    const refused = await h.api("POST", `/api/bots/${h.bot.id}/computer/provision`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe("fixture-vps is in a cooldown and refuses connections for now, so the bot has no computer until it ends. Try again later.");
    expect(h.row()).toBeNull();
  } finally { await h.close(); }
}, 30_000);

it.skipIf(process.platform === "win32")("finishes a bot's first Desktop when its turn ends while the Desktop is being made", async () => {
  const h = await harness();
  try {
    writeFileSync(h.createHold, "");
    h.script([{ name: "get_screen_size", server: "computer", input: {} }]);
    expect((await h.api("POST", `/api/bots/${h.bot.id}/messages`, { text: "How big is your screen?" })).status).toBe(202);
    await expect.poll(() => existsSync(`${h.createHold}.started`), { timeout: 15_000, interval: 25 }).toBe(true);
    expect((await h.api("POST", `/api/bots/${h.bot.id}/interrupt`, {})).status).toBe(200);
    await expect.poll(async () => (await h.api("GET", "/api/bots?messages=0")).body.bots.find((entry: { id: string }) => entry.id === h.bot.id)?.busy, { timeout: 15_000 }).toBe(false);
    rmSync(h.createHold);
    await expect.poll(() => h.row()?.State.Running, { timeout: 15_000, interval: 50 }).toBe(true);
  } finally { await h.close(); }
}, 60_000);
