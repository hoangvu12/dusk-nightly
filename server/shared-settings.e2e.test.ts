import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

import { runControlDusk } from "../scripts/control-dusk.ts";
import type { HomeView } from "../shared/home.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const ORDER_PREF = "duskbot.sidebarSectionOrder.v1";
const ORDER = JSON.stringify(["section:Research-7f3a", "builtin:bots", "order-marker-51c2"]);
const EMPTY_SECTION = "Research-7f3a";

let linked: LinkedServers;
let desktopD: LinkedServer;
let laptopC: LinkedServer;
let serverA: LinkedServer;
let writerId: string;

async function api<T = any>(server: LinkedServer, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${server.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  return { status: response.status, body: await response.json() as T };
}

const sections = (server: LinkedServer) => api<{ sections?: string[]; error?: string }>(server, "/api/sidebar-sections");
const prefs = (server: LinkedServer) => api<{ prefs: Record<string, { value: string | null; at: number }> }>(server, "/api/settings-sync/ui").then((answer) => answer.body.prefs);
const setPref = (server: LinkedServer, name: string, value: string) => api(server, "/api/settings-sync/ui", { method: "PUT", body: { name, value, at: Date.now() } });
const sectionOf = (server: LinkedServer, botId: string) =>
  api<{ bots: Array<{ id: string; section?: string }> }>(server, "/api/bots?messages=0").then((answer) => answer.body.bots.find((bot) => bot.id === botId)?.section);

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const info = statSync(path, { throwIfNoEntry: false });
    if (!info) return [];
    return info.isDirectory() ? filesUnder(path) : [path];
  });
}
const holding = (server: LinkedServer, text: string) => filesUnder(server.dataDir).filter((path) => readFileSync(path).toString("utf8").includes(text));

beforeAll(async () => {
  linked = await launchLinkedServers(["desktop-d", "laptop-c", "server-a"]);
  [desktopD, laptopC, serverA] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
  expect((await api<HomeView>(desktopD, "/api/home", { method: "PUT", body: { home: desktopD.id } })).status).toBe(200);
  for (const server of [laptopC, serverA]) {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const { body } = await api<HomeView>(server, "/api/home");
      if (body.home === desktopD.id && body.reachable) break;
      if (Date.now() > deadline) throw new Error(`${server.host} did not follow Home: ${JSON.stringify(body)}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  await runControlDusk(["new-bot", "--name", "Writer", "--url", laptopC.url]);
  writerId = (await api<{ bots: Array<{ id: string; name: string }> }>(laptopC, "/api/bots?messages=0")).body.bots.find((bot) => bot.name === "Writer")!.id;
}, 120_000);

afterAll(async () => {
  await linked?.close();
}, 60_000);

it("a section order and sections changed on Laptop C are read back on Server A straight from Home", async () => {
  expect((await setPref(laptopC, ORDER_PREF, ORDER)).body).toMatchObject({ ok: true });
  expect((await prefs(serverA))[ORDER_PREF]?.value).toBe(ORDER);

  expect((await api(laptopC, "/api/sidebar-sections", { method: "POST", body: { name: EMPTY_SECTION } })).status).toBe(200);
  expect((await sections(serverA)).body.sections).toContain(EMPTY_SECTION);

  expect((await api(laptopC, "/api/sidebar-sections", { method: "POST", body: { name: "Clients", botIds: [writerId] } })).status).toBe(200);
  expect((await sections(serverA)).body.sections).toContain("Clients");

  const renamed = await api(serverA, "/api/sidebar-sections?section=Clients", { method: "PATCH", body: { name: "Customers" } });
  expect(renamed.status).toBe(200);
  expect(await sectionOf(laptopC, writerId)).toBe("Customers");
  const onHome = (await sections(desktopD)).body.sections;
  expect(onHome).toContain("Customers");
  expect(onHome).not.toContain("Clients");
}, 60_000);

it("keeps Home's section list and section order only in Home's data folder", async () => {
  for (const server of [laptopC, serverA]) {
    expect(holding(server, EMPTY_SECTION), server.host).toEqual([]);
    expect(holding(server, "order-marker-51c2"), server.host).toEqual([]);
  }
  expect(holding(desktopD, EMPTY_SECTION).length).toBeGreaterThan(0);
  expect(holding(desktopD, "order-marker-51c2").length).toBeGreaterThan(0);
}, 30_000);

it("with Home stopped, Laptop C says the shared settings are unavailable and keeps its own settings and bots", async () => {
  await desktopD.stop();
  try {
    const listed = await sections(laptopC);
    expect(listed.status).toBe(503);
    expect(listed.body.error).toMatch(/Home is unavailable/);
    expect((await prefs(laptopC))[ORDER_PREF]).toBeUndefined();
    const refused = await setPref(laptopC, ORDER_PREF, "[]");
    expect(refused.status).toBe(503);
    expect(refused.body.error).toMatch(/Home is unavailable/);
    expect((await api(laptopC, "/api/sidebar-sections?section=Customers", { method: "PATCH", body: { name: "Buyers" } })).status).toBe(503);

    expect((await setPref(laptopC, "dusk-skin", "paper")).body).toMatchObject({ ok: true });
    expect((await prefs(laptopC))["dusk-skin"]?.value).toBe("paper");
    expect(await sectionOf(laptopC, writerId)).toBe("Customers");
  } finally {
    await desktopD.start();
  }
  await expect.poll(async () => (await sections(laptopC)).status, { timeout: 20_000 }).toBe(200);
  expect((await prefs(laptopC))[ORDER_PREF]?.value).toBe(ORDER);
}, 90_000);
