import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { WireComputer } from "../shared/computers.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";
import { startFakeE2b } from "./testing/fake-e2b.ts";

const KEY = `e2b_${randomBytes(20).toString("hex")}`;
const SETTLE_MS = 20_000;

let fake: Awaited<ReturnType<typeof startFakeE2b>>;
let linked: LinkedServers;
let desktopD: LinkedServer;
let laptopC: LinkedServer;
const ENV_KEYS = ["DUSK_E2B_API_URL", "DUSK_VERIFY_HOME_OUTSIDE"] as const;
const envBefore = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

async function api<T = any>(server: LinkedServer, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${server.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(60_000),
  });
  return { status: response.status, body: await response.json() as T };
}

async function within<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function sandboxFor(server: LinkedServer, computer: WireComputer, name: string): Promise<void> {
  const bot = (await api<{ bot: { id: string } }>(server, "/api/bots", { method: "POST", body: { name } })).body.bot;
  expect((await api(server, `/api/bots/${bot.id}`, { method: "PATCH", body: { computer: "cloud", vpsAlias: computer.alias, browser: false } })).status).toBe(200);
  const before = fake.sandboxes.size;
  await api(server, `/api/bots/${bot.id}/computer/provision`, { method: "POST", body: {} });
  expect(fake.sandboxes.size).toBe(before + 1);
}

const sshDir = () => dirname(execFileSync(process.platform === "win32" ? "where" : "which", ["ssh-keygen"], { encoding: "utf8" }).split(/\r?\n/)[0]!);

describe("removing E2B from Computers", () => {
  beforeAll(async () => {
    fake = await startFakeE2b({ apiKey: KEY });
    Object.assign(process.env, { DUSK_E2B_API_URL: fake.endpoints.apiUrl, DUSK_VERIFY_HOME_OUTSIDE: "1" });
    linked = await launchLinkedServers(["desktop-d", "laptop-c"], { pathFirst: sshDir() });
    [desktopD, laptopC] = linked.servers as [LinkedServer, LinkedServer];
    expect((await api(desktopD, "/api/home", { method: "PUT", body: { home: desktopD.id } })).status).toBe(200);
  }, 120_000);

  afterAll(async () => {
    await linked?.close();
    await fake?.close();
    for (const key of ENV_KEYS) { if (envBefore[key] === undefined) delete process.env[key]; else process.env[key] = envBefore[key]; }
  }, 60_000);

  it("deletes the sandboxes its bots made on every Device, not only on the one it was removed from", async () => {
    const added = await api<{ computer: WireComputer }>(desktopD, "/api/computers", { method: "POST", body: { kind: "e2b", name: "E2B", address: "", secret: KEY } });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const computer = added.body.computer;
    expect(await within(() => api<{ computers: WireComputer[] }>(laptopC, "/api/computers").then((answer) => answer.body.computers), (list) => list.length > 0)).toEqual([computer]);

    await sandboxFor(desktopD, computer, "On Desktop D");
    await sandboxFor(laptopC, computer, "On Laptop C");
    await sandboxFor(laptopC, computer, "Also on Laptop C");
    expect(fake.sandboxes.size).toBe(3);

    const removed = await api(desktopD, `/api/computers/${computer.id}`, { method: "DELETE" });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect([...fake.sandboxes.values()].map((sandbox) => sandbox.state)).toEqual([]);
  }, 180_000);
});
