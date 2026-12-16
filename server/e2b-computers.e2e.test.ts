import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { WireComputer } from "../shared/computers.ts";
import { launchRestartableServer, type RestartableServer } from "./testing/restartable-server.ts";
import { startFakeE2b } from "./testing/fake-e2b.ts";

const KEY = `e2b_${randomBytes(20).toString("hex")}`;

let fake: Awaited<ReturnType<typeof startFakeE2b>>;
let server: RestartableServer;
let computer: WireComputer;
const envBefore = { DUSK_E2B_API_URL: process.env.DUSK_E2B_API_URL, DUSK_VERIFY_HOME_OUTSIDE: process.env.DUSK_VERIFY_HOME_OUTSIDE };

async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${server.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(60_000),
  });
  return { status: response.status, body: await response.json() as T };
}

async function botOnE2b(name: string): Promise<{ id: string; threadId: string }> {
  const bot = (await api<{ bot: { id: string; threadId: string } }>("/api/bots", { method: "POST", body: { name } })).body.bot;
  const patched = await api(`/api/bots/${bot.id}`, { method: "PATCH", body: { computer: "cloud", vpsAlias: computer.alias, browser: false } });
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  return bot;
}

const sandboxOf = (botMetadata: string) => [...fake.sandboxes.values()].filter((sandbox) => (sandbox.create.metadata as Record<string, string>).duskBot === botMetadata);
const sshDir = () => dirname(execFileSync(process.platform === "win32" ? "where" : "which", ["ssh-keygen"], { encoding: "utf8" }).split(/\r?\n/)[0]!);

describe("E2B added once in Computers", () => {
  beforeAll(async () => {
    fake = await startFakeE2b({ apiKey: KEY });
    Object.assign(process.env, { DUSK_E2B_API_URL: fake.endpoints.apiUrl, DUSK_VERIFY_HOME_OUTSIDE: "1" });
    server = await launchRestartableServer({ pathFirst: sshDir() });
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await fake?.close();
    for (const [key, value] of Object.entries(envBefore)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }, 60_000);

  it("refuses a key that isn't an E2B API key", async () => {
    expect((await api("/api/computers", { method: "POST", body: { kind: "e2b", name: "E2B", address: "", secret: "-----BEGIN OPENSSH PRIVATE KEY-----" } })).status).toBe(400);
    expect((await api<{ computers: WireComputer[] }>("/api/computers")).body.computers).toEqual([]);
  });

  it("lists E2B by name, keeping its key in the vault and never showing it", async () => {
    const added = await api<{ computer: WireComputer }>("/api/computers", { method: "POST", body: { kind: "e2b", name: "E2B", address: "", secret: KEY } });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    computer = added.body.computer;
    expect(computer).toMatchObject({ kind: "e2b", name: "E2B", address: "E2B" });
    expect((await api<{ computers: WireComputer[] }>("/api/computers")).body.computers).toEqual([computer]);
    expect(JSON.stringify(await api("/api/computers"))).not.toContain(KEY);
    expect(JSON.stringify(await api("/api/saved-secrets"))).not.toContain(KEY);
    expect(fake.sandboxes.size).toBe(0);
  });

  it("gives each bot set to it its own sandbox on first use, reached over SSH through the bridge", async () => {
    const [first, second] = [await botOnE2b("Sandbox one"), await botOnE2b("Sandbox two")];
    expect(fake.sandboxes.size, "no sandbox before first use").toBe(0);

    for (const bot of [first, second]) {
      const before = fake.sshdConnections();
      await api(`/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} });
      expect(fake.sshdConnections(), "the Desktop's Docker commands reached the sandbox's sshd").toBeGreaterThan(before);
    }
    expect(fake.sandboxes.size).toBe(2);
    for (const sandbox of fake.sandboxes.values()) {
      expect(sandbox.create).toMatchObject({ templateID: "dusk-desktop", autoPause: true, network: { allowPublicTraffic: false } });
      expect(sandbox.files.get("/home/user/.ssh/authorized_keys")?.content).toMatch(/^ssh-ed25519 /);
      expect(sandboxOf((sandbox.create.metadata as Record<string, string>).duskBot!)).toHaveLength(1);
    }

    await api(`/api/bots/${first.id}/computer/provision`, { method: "POST", body: {} });
    expect(fake.sandboxes.size, "a bot's next screen action reuses its sandbox").toBe(2);
  }, 120_000);

  it("checks a bot's computer the way the background upkeep does without creating or resuming its sandbox", async () => {
    const bot = await botOnE2b("Upkeep");
    const existing = new Set(fake.sandboxes.keys());
    const first = await api(`/api/bots/${bot.id}/computer`);
    expect(fake.sandboxes.size, "a status check creates no sandbox").toBe(existing.size);
    expect(first.body, "a sandbox not made yet is a computer to create, not one that can't be reached").toMatchObject({ container: "missing", problem: "No dusk bot container exists for this bot on the VPS" });

    await api(`/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} });
    const created = [...fake.sandboxes.values()].filter((one) => !existing.has(one.id));
    expect(created).toHaveLength(1);
    const sandbox = created[0]!;
    await server.stop();
    sandbox.state = "paused";
    await server.start();
    const connects = fake.requests.filter((request) => request.path.endsWith("/connect")).length;
    await api(`/api/bots/${bot.id}/computer`);
    await api(`/api/bots/${bot.id}/computer`);
    expect(sandbox.state, "a status check leaves a paused sandbox paused").toBe("paused");
    expect(fake.requests.filter((request) => request.path.endsWith("/connect")).length).toBe(connects);

    await api(`/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} });
    expect(sandbox.state, "the bot's next screen action resumes it").toBe("running");
  }, 120_000);

  it("answers a plain message from a bot set to E2B without resuming its paused sandbox", async () => {
    const bot = await botOnE2b("Plain chat");
    const existing = new Set(fake.sandboxes.keys());
    await api(`/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} });
    const sandbox = [...fake.sandboxes.values()].find((one) => !existing.has(one.id))!;
    await server.stop();
    sandbox.state = "paused";
    await server.start();
    const connects = fake.requests.filter((request) => request.path.endsWith("/connect")).length;
    const replies = async () => (await api<{ messages: Array<{ role: string; kind: string }> }>(`/api/threads/${bot.threadId}/messages`)).body.messages
      .filter((line) => line.role === "bot" && line.kind === "text").length;
    const before = await replies();

    expect((await api(`/api/bots/${bot.id}/messages`, { method: "POST", body: { text: "what is 2 + 2" } })).status).toBeLessThan(300);
    const deadline = Date.now() + 30_000;
    while (await replies() === before && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 250));
    expect(await replies()).toBeGreaterThan(before);
    expect(sandbox.state).toBe("paused");
    expect(fake.requests.filter((request) => request.path.endsWith("/connect")).length).toBe(connects);
    expect(fake.sandboxes.size).toBe(existing.size + 1);
  }, 120_000);

  it("pauses a bot's sandbox when the bot is switched to another computer", async () => {
    const bot = await botOnE2b("Switches off");
    const existing = new Set(fake.sandboxes.keys());
    await api(`/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} });
    const sandbox = [...fake.sandboxes.values()].find((one) => !existing.has(one.id))!;
    expect(sandbox.state).toBe("running");

    const switched = await api(`/api/bots/${bot.id}`, { method: "PATCH", body: { computer: "local" } });
    expect(switched.status, JSON.stringify(switched.body)).toBe(200);
    const deadline = Date.now() + 15_000;
    while (sandbox.state !== "paused" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 250));
    expect(sandbox.state).toBe("paused");
  }, 120_000);

  it("deletes the bots' sandboxes when E2B is removed, and puts its bots back on choosing for themselves", async () => {
    const removed = await api<{ computers: WireComputer[] }>(`/api/computers/${computer.id}`, { method: "DELETE" });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body.computers).toEqual([]);
    expect(fake.sandboxes.size).toBe(0);

    const deadline = Date.now() + 15_000;
    let bots: Array<{ vpsAlias?: string; computer?: string }> = [];
    do {
      bots = (await api<{ bots: typeof bots }>("/api/bots?messages=0")).body.bots;
      if (!bots.some((bot) => bot.vpsAlias === computer.alias)) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    } while (Date.now() < deadline);
    expect(bots.filter((bot) => bot.vpsAlias === computer.alias)).toEqual([]);
  }, 60_000);
});
