import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { HomeView } from "../shared/home.ts";
import { TokenStore } from "./app-tokens/store.ts";
import { createSealer } from "./home/seal.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const PASSWORD = "plain-password-4f1c9e";
const NEW_PASSWORD = "while-home-slept-77ab";
const LATER_PASSWORD = "after-the-move-3d0e";
const SECRET = "vault-secret-value-9b2d";
const COMPOSIO_KEY = "ak_composio-test-6e1f";
const APP_TOKEN = "ntn_pasted-token-2c7d";
const SECRETS = [PASSWORD, NEW_PASSWORD, LATER_PASSWORD, SECRET];
const SETTLE_MS = 20_000;

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let laptopC: LinkedServer;
const homeOutsideBefore = process.env.DUSK_VERIFY_HOME_OUTSIDE;

async function api<T = any>(server: LinkedServer, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${server.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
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

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const home = (server: LinkedServer) => api<HomeView>(server, "/api/home").then((answer) => answer.body);
const loginNames = (server: LinkedServer) => api<{ logins: Array<{ username: string }> }>(server, "/api/logins").then((answer) => (answer.body.logins ?? []).map((login) => login.username).sort());
const vaultLabels = (server: LinkedServer) => api<{ secrets: Array<{ label: string }> }>(server, "/api/saved-secrets").then((answer) => answer.body.secrets.map((secret) => secret.label));
const sections = (server: LinkedServer) => api<{ sections: string[] }>(server, "/api/sidebar-sections").then((answer) => answer.body.sections);
const mcpServers = (server: LinkedServer) => api<{ servers: Array<{ name: string }> }>(server, "/api/mcp/servers").then((answer) => answer.body.servers.map((one) => one.name));
const sidebarOrder = (server: LinkedServer) => api<{ prefs: Record<string, { value: string | null }> }>(server, "/api/settings-sync/ui").then((answer) => answer.body.prefs["duskbot.sidebarSectionOrder.v1"]?.value);
const appLabels = (server: LinkedServer) => api<{ accounts: Array<{ label: string }> }>(server, "/api/app-tokens").then((answer) => answer.body.accounts.map((account) => account.label));
const composioMode =(server: LinkedServer) => api(server, "/api/config").then((answer) => answer.body.composio?.mode);
const threadLimit =(server: LinkedServer) => api(server, "/api/config").then((answer) => answer.body.threads?.maxConcurrentPerBot);
const newBotComputer = (server: LinkedServer) => api(server, "/api/bot-defaults").then((answer) => answer.body.defaults?.profile?.computer);
const addLogin = (server: LinkedServer, username: string, password: string) =>
  api(server, "/api/logins", { method: "POST", body: { site: "example.com", username, password, bots: "all" } });
async function deleteLogin(server: LinkedServer, username: string): Promise<number> {
  const { body } = await api<{ logins: Array<{ id: string; username: string }> }>(server, "/api/logins");
  return (await api(server, `/api/logins/${body.logins.find((login) => login.username === username)!.id}`, { method: "DELETE" })).status;
}

async function allFollow(id: string): Promise<void> {
  for (const server of [desktopD, serverA, laptopC]) {
    expect(await within(() => home(server), (view) => view.home === id && view.reachable), server.host).toMatchObject({ home: id, reachable: true });
  }
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const info = statSync(path, { throwIfNoEntry: false });
    if (!info) return [];
    return info.isDirectory() ? filesUnder(path) : [path];
  });
}

function pullFrom(to: LinkedServer, from: LinkedServer, key: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ key, versions: {} });
    const req = request({ host: to.address, port: linked.linkPort, path: "/link/home-pull", method: "POST", localAddress: from.address,
      headers: { "content-type": "application/json", "x-dusk-device": from.id } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    req.on("error", reject);
    req.end(body);
  });
}

beforeAll(async () => {
  process.env.DUSK_VERIFY_HOME_OUTSIDE = "1";
  linked = await launchLinkedServers(["desktop-d", "server-a", "laptop-c"]);
  [desktopD, serverA, laptopC] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
}, 120_000);

afterAll(async () => {
  await linked?.close();
  if (homeOutsideBefore === undefined) delete process.env.DUSK_VERIFY_HOME_OUTSIDE;
  else process.env.DUSK_VERIFY_HOME_OUTSIDE = homeOutsideBefore;
}, 60_000);

describe("Home and shared settings", () => {
  it("has no Home until the owner picks one, and every Device follows the pick", async () => {
    expect(await home(desktopD)).toMatchObject({ home: null, reachable: false });
    expect((await api(desktopD, "/api/home", { method: "PUT", body: { home: "no-such-device" } })).status).toBe(404);
    const picked = await api<HomeView>(desktopD, "/api/home", { method: "PUT", body: { home: serverA.id } });
    expect(picked.status).toBe(200);
    expect(picked.body.home).toBe(serverA.id);
    await allFollow(serverA.id);
    expect((await home(laptopC)).devices.map((device) => device.name).sort()).toEqual(["desktop-d", "laptop-c", "server-a"]);
  }, 60_000);

  it("reads a shared setting changed on one Device back on another", async () => {
    expect((await addLogin(desktopD, "owner", PASSWORD)).status).toBe(201);
    const { bot } = (await api<{ bot: { id: string } }>(desktopD, "/api/bots", { method: "POST", body: { name: "Shopper" } })).body;
    expect((await api(desktopD, "/api/saved-secrets", { method: "POST", body: { label: "Shop API key", bots: [bot.id], value: SECRET } })).status).toBe(200);
    expect((await api(desktopD, "/api/sidebar-sections", { method: "POST", body: { name: "Research" } })).status).toBeLessThan(300);
    expect((await api(desktopD, "/api/mcp/servers", { method: "POST", body: { name: "notes", type: "http", url: "https://notes.example.invalid/mcp", enabled: false } })).status).toBeLessThan(300);
    const order = JSON.stringify(["section:Research", "builtin:bots"]);
    expect((await api(desktopD, "/api/settings-sync/ui", { method: "PUT", body: { name: "duskbot.sidebarSectionOrder.v1", value: order, at: Date.now() } })).status).toBe(200);

    expect(await within(() => loginNames(laptopC), (names) => names.includes("owner"))).toEqual(["owner"]);
    expect(await within(() => vaultLabels(laptopC), (labels) => labels.length > 0)).toEqual(["Shop API key"]);
    expect(await within(() => sections(laptopC), (names) => names.includes("Research"))).toContain("Research");
    expect(await within(() => mcpServers(laptopC), (names) => names.includes("notes"))).toContain("notes");
    expect(await within(() => sidebarOrder(laptopC), (value) => value === order)).toBe(order);
    expect(await loginNames(serverA)).toEqual(["owner"]);
  }, 60_000);

  it("starts a new bot on another Device on the New bot defaults set on one", async () => {
    expect((await api(desktopD, "/api/config", { method: "PATCH", body: { newBotDefaults: { profile: { computer: "off" }, memory: {}, skills: [], routines: [] } } })).status).toBe(200);
    expect(await within(() => newBotComputer(laptopC), (computer) => computer === "off")).toBe("off");
    const made = await api<{ bot: { computer?: string } }>(laptopC, "/api/bots", { method: "POST", body: { name: "Porter" } });
    expect(made.status).toBe(201);
    expect(made.body.bot.computer).toBe("off");
  }, 60_000);

  it("uses a Composio key saved on one Device on every other, never in plain text there, and drops it everywhere when cleared", async () => {
    await desktopD.stop();
    const file = join(desktopD.dataDir, "config.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), composio: { apiKey: COMPOSIO_KEY } }));
    await desktopD.start();
    for (const server of [laptopC, serverA]) expect(await within(() => composioMode(server), (mode) => mode === "self-hosted"), server.host).toBe("self-hosted");
    for (const path of [laptopC, serverA].flatMap((server) => [...filesUnder(dirname(server.dataDir)), server.logPath])) {
      expect(readFileSync(path).toString("latin1").includes(COMPOSIO_KEY), path).toBe(false);
    }

    expect((await api(desktopD, "/api/config", { method: "PATCH", body: { composio: { apiKey: "" } } })).status).toBe(200);
    for (const server of [laptopC, serverA]) expect(await within(() => composioMode(server), (mode) => mode !== "self-hosted"), server.host).not.toBe("self-hosted");
  }, 90_000);

  it("uses an app connected with a pasted token on one Device on every other, never in plain text there, until removed", async () => {
    await desktopD.stop();
    new TokenStore(desktopD.dataDir).put({ id: "a1b2c3d4e5f60718", app: "notion", label: "Owner's notes", server: "notion", fields: { token: APP_TOKEN },
      mcpKey: "f".repeat(64), via: "token", connectedAt: Date.now() });
    await desktopD.start();
    expect(await within(() => appLabels(laptopC), (labels) => labels.length > 0)).toEqual(["Owner's notes"]);
    expect(await mcpServers(laptopC)).toContain("notion");
    for (const path of [laptopC, serverA].flatMap((server) => [...filesUnder(dirname(server.dataDir)), server.logPath])) {
      expect(readFileSync(path).toString("latin1").includes(APP_TOKEN), path).toBe(false);
    }

    expect((await api(laptopC, "/api/app-tokens/accounts/a1b2c3d4e5f60718", { method: "DELETE" })).status).toBe(200);
    expect(await within(() => appLabels(desktopD), (labels) => !labels.length)).toEqual([]);
  }, 90_000);

  it("keeps a per-Device setting on its own Device", async () => {
    const before = await threadLimit(laptopC);
    expect((await api(desktopD, "/api/config", { method: "PATCH", body: { threads: { maxConcurrentPerBot: 3 } } })).status).toBe(200);
    expect(await threadLimit(desktopD)).toBe(3);
    expect((await api(desktopD, "/api/sidebar-sections", { method: "POST", body: { name: "After the limit" } })).status).toBeLessThan(300);
    expect(await within(() => sections(laptopC), (names) => names.includes("After the limit"))).toContain("After the limit");
    expect(await threadLimit(laptopC)).toBe(before);
    expect(before).not.toBe(3);
  }, 30_000);

  it("reads no login or secret on another Device while Home is stopped, and keeps no copy there", async () => {
    for (const server of [desktopD, laptopC]) {
      for (const name of ["logins.json.enc", "saved-secrets.json.enc", "computers.json"]) expect(existsSync(join(server.dataDir, name)), `${name} on ${server.host}`).toBe(false);
    }
    await serverA.stop();
    expect(await within(() => home(desktopD), (view) => !view.reachable)).toMatchObject({ home: serverA.id, reachable: false });
    for (const server of [desktopD, laptopC]) {
      for (const path of ["/api/logins", "/api/saved-secrets"]) {
        expect(await api(server, path), `${path} on ${server.host}`).toEqual({ status: 503, body: { error: "Home is offline, so the Vault can't be read until it is back." } });
      }
    }
    expect((await addLogin(desktopD, "while-down", NEW_PASSWORD)).status).toBe(503);

    await serverA.start();
    for (const server of [serverA, desktopD, laptopC]) expect(await within(() => loginNames(server), (names) => same(names, ["owner"])), server.host).toEqual(["owner"]);
    expect((await addLogin(laptopC, "laptop-c-later", NEW_PASSWORD)).status).toBe(201);
    expect(await deleteLogin(desktopD, "owner")).toBe(200);
    expect(await loginNames(serverA)).toEqual(["laptop-c-later"]);
  }, 120_000);

  it("moves the shared settings to a new Home, which every Device follows, and works without the old one", async () => {
    const moved = await api<HomeView>(laptopC, "/api/home", { method: "PUT", body: { home: laptopC.id } });
    expect(moved.status).toBe(200);
    await allFollow(laptopC.id);

    await serverA.stop();
    expect((await addLogin(desktopD, "after-move", LATER_PASSWORD)).status).toBe(201);
    expect(await within(() => loginNames(laptopC), (names) => names.length === 2)).toEqual(["after-move", "laptop-c-later"]);
    expect(await vaultLabels(laptopC)).toEqual(["Shop API key"]);
    expect(await home(desktopD)).toMatchObject({ home: laptopC.id, reachable: true });
    await serverA.start();
    expect(await within(() => loginNames(serverA), (names) => names.length === 2)).toEqual(["after-move", "laptop-c-later"]);
    expect(await within(() => home(serverA), (view) => view.reachable)).toMatchObject({ home: laptopC.id, reachable: true });
  }, 120_000);

  it("never has a secret in plain text in a data folder or on the wire", async () => {
    const files = [...new Set([desktopD, serverA, laptopC].flatMap((server) => [...filesUnder(dirname(server.dataDir)), server.logPath]))];
    expect(files.length).toBeGreaterThan(20);
    for (const path of files) {
      const text = readFileSync(path).toString("latin1");
      for (const secret of SECRETS) expect(text.includes(secret), `${secret} in ${path}`).toBe(false);
    }

    const sealer = createSealer();
    const wire = await pullFrom(laptopC, desktopD, sealer.publicKey);
    for (const secret of SECRETS) expect(wire.includes(secret)).toBe(false);
    const answer = JSON.parse(wire) as { key: string; docs: Record<string, { sealed: string }> };
    expect(JSON.stringify(sealer.open(answer.docs.logins!.sealed, answer.key))).toContain(LATER_PASSWORD);
    expect(JSON.stringify(sealer.open(answer.docs.vault!.sealed, answer.key))).toContain(SECRET);
  }, 60_000);
});
