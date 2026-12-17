import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { OWN_ONLY_HEADER } from "./device-bots/serve.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const SETTLE_MS = 20_000;
const homeOutsideBefore = process.env.DUSK_VERIFY_HOME_OUTSIDE;

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let laptopC: LinkedServer;
const ids: Record<string, string> = {};

async function api(server: LinkedServer, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function within<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = SETTLE_MS): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const keepsOwnDusk = async (server: LinkedServer) => ((await (await fetch(`${server.url}/api/bots?messages=0`, { headers: { [OWN_ONLY_HEADER]: "1" } })).json() as { bots: Array<{ defaultBot?: object }> }).bots)
  .some((bot) => bot.defaultBot);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const listed = async (server: LinkedServer) => (await api(server, "GET", "/api/bots?messages=0")).body.bots as Array<{ id: string; name: string; section?: string | null }>;
const allIds = async (server: LinkedServer) => (await listed(server)).map((bot) => bot.id);
const ours = async (server: LinkedServer) => (await listed(server)).filter((bot) => bot.id in names).map((bot) => names[bot.id]);
const names: Record<string, string> = {};
const reorder = (server: LinkedServer, order: string[]) => api(server, "PUT", "/api/bots/order", { botIds: order.map((name) => ids[name]) });

async function everyDeviceShows(order: string[]): Promise<void> {
  const devices = [desktopD, serverA, laptopC];
  for (const server of devices) expect(await within(() => ours(server), (shown) => same(shown, order)), server.host).toEqual(order);
  const lists = await within(() => Promise.all(devices.map(allIds)), (all) => all.every((ids) => same(ids, all[0])));
  devices.forEach((server, at) => expect(lists[at], server.host).toEqual(lists[0]));
}

beforeAll(async () => {
  process.env.DUSK_VERIFY_HOME_OUTSIDE = "1";
  linked = await launchLinkedServers(["desktop-d", "server-a", "laptop-c"]);
  [desktopD, serverA, laptopC] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
  expect((await api(desktopD, "PUT", "/api/home", { home: serverA.id })).status).toBe(200);
  for (const server of [desktopD, laptopC]) expect(await within(() => keepsOwnDusk(server), (kept) => !kept), `${server.host} keeps its own dusk bot`).toBe(false);
  for (const [server, name] of [[desktopD, "Alpha"], [desktopD, "Bravo"], [laptopC, "Charlie"], [serverA, "Delta"]] as const) {
    const bot = (await api(server, "POST", "/api/bots", { name })).body.bot as { id: string };
    ids[name] = bot.id;
    names[bot.id] = name;
  }
  expect((await api(desktopD, "PATCH", `/api/bots/${ids.Alpha}`, { section: "Research" })).status).toBe(200);
  for (const server of [desktopD, serverA, laptopC]) expect(await within(() => ours(server), (shown) => shown.length === 4), server.host).toHaveLength(4);
}, 120_000);

afterAll(async () => {
  await linked?.close();
  if (homeOutsideBefore === undefined) delete process.env.DUSK_VERIFY_HOME_OUTSIDE;
  else process.env.DUSK_VERIFY_HOME_OUTSIDE = homeOutsideBefore;
}, 60_000);

describe("the sidebar bot order", () => {
  it("is the same on every Device after a reorder on any of them, across bots on different Devices", async () => {
    const fromDesktopD = ["Delta", "Alpha", "Charlie", "Bravo"];
    const placed = await reorder(desktopD, fromDesktopD);
    expect(placed.status).toBe(200);
    expect((placed.body.botIds as string[]).filter((id) => id in names).map((id) => names[id])).toEqual(fromDesktopD);
    await everyDeviceShows(fromDesktopD);

    expect((await reorder(laptopC, ["Bravo", "Delta"])).status).toBe(200);
    await everyDeviceShows(["Bravo", "Alpha", "Charlie", "Delta"]);

    expect((await reorder(serverA, ["Charlie", "Bravo"])).status).toBe(200);
    await everyDeviceShows(["Charlie", "Alpha", "Bravo", "Delta"]);
  }, 120_000);

  it("rejects a reorder naming a bot no Device has", async () => {
    expect(await api(desktopD, "PUT", "/api/bots/order", { botIds: [ids.Alpha, "no-such-bot"] })).toEqual({ status: 400, body: { error: "unknown bot: no-such-bot" } });
    expect((await api(desktopD, "PUT", "/api/bots/order", { botIds: [] })).status).toBe(400);
  });

  it("refuses a reorder while Home is stopped, and keeps Home's order", async () => {
    const homeOrder = await ours(serverA);
    await serverA.stop();
    expect((await reorder(desktopD, ["Bravo", "Alpha"])).status).toBe(503);
    await serverA.start();
    await everyDeviceShows(homeOrder);
  }, 120_000);

  it("keeps a bot's place and section on every Device after it moves to another Device", async () => {
    const before = await allIds(desktopD);
    expect((await api(desktopD, "POST", `/api/device-moves/${ids.Alpha}`, { deviceId: laptopC.id })).status).toBe(202);
    const done = await within(async () => (await api(desktopD, "GET", `/api/device-moves/${ids.Alpha}`)).body.move, (move) => move?.state !== "moving", 60_000);
    expect(done).toMatchObject({ state: "moved" });

    for (const server of [desktopD, serverA, laptopC]) {
      expect(await within(() => allIds(server), (shown) => same(shown, before)), server.host).toEqual(before);
      expect((await listed(server)).find((bot) => bot.id === ids.Alpha), server.host).toMatchObject({ name: "Alpha", section: "Research" });
    }
  }, 120_000);
});
