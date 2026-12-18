import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ON_DEVICE_PARAM, type WireDevice } from "../shared/device-link.ts";
import { OFFLINE_WITHIN_MS } from "./device-link/link.ts";
import { launchLinkedServers, recentlyOfflineError, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const POLL = { timeout: 30_000, interval: 250 };

let linked: LinkedServers;
let laptopC: LinkedServer;
let serverA: LinkedServer;

type ListedBot = { id: string; name: string; threadId: string; description?: string; deviceOffline?: boolean; defaultBot?: unknown; tasks?: Array<{ threadId: string; title: string }> };
type Line = { role: string; kind: string; text?: string; tool?: { name: string } };

async function api(server: LinkedServer, method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, ...(await res.json().catch(() => ({})) as object) };
}
const bots = async (server: LinkedServer): Promise<ListedBot[]> => (await api(server, "GET", "/api/bots?messages=0")).bots;
const named = async (server: LinkedServer, name: string) => (await bots(server)).find((bot) => bot.name === name);
const lines = async (server: LinkedServer, threadId: string): Promise<Line[]> => (await api(server, "GET", `/api/threads/${threadId}/messages?limit=200`)).messages ?? [];
const create = (name: string, deviceId?: string) =>
  api(laptopC, "POST", `/api/bots${deviceId ? `?${ON_DEVICE_PARAM}=${deviceId}` : ""}`, { name, greeting: false, useDefaults: false });

beforeAll(async () => {
  linked = await launchLinkedServers(["laptop-c", "server-a"]);
  [laptopC, serverA] = linked.servers as [LinkedServer, LinkedServer];
}, 120_000);

afterAll(async () => {
  await linked?.close();
}, 60_000);

describe("choosing the Device for a new bot or thread", () => {
  it("puts a bot made with no choice on the Device the app is on", async () => {
    expect((await create("Stays")).status).toBe(201);
    expect(await named(laptopC, "Stays")).toMatchObject({ name: "Stays" });
    expect((await named(laptopC, "Stays"))).not.toHaveProperty("deviceOffline");
    await expect.poll(async () => (await named(serverA, "Stays"))?.deviceOffline, POLL).toBe(false);
  });

  it("puts a bot on the chosen Device, in the one list, where the app can write to it", async () => {
    const made = await create("Travels", serverA.id);
    expect(made.status).toBe(201);
    await expect.poll(async () => (await api(laptopC, "PATCH", `/api/bots/${made.bot.id}`, { description: "set from Laptop C" })).status, POLL).toBe(200);
    const onServerA = await named(serverA, "Travels");
    expect(onServerA).toMatchObject({ id: made.bot.id, description: "set from Laptop C" });
    expect(onServerA).not.toHaveProperty("deviceOffline");
    await expect.poll(async () => (await named(laptopC, "Travels"))?.deviceOffline, POLL).toBe(false);
  });

  it("lists the Devices for a new thread as the bot's own Device sees them", async () => {
    const [stays, travels] = [await named(laptopC, "Stays"), await named(laptopC, "Travels")];
    const menu = async (botId: string): Promise<WireDevice[]> => (await api(laptopC, "GET", `/api/bots/${botId}/devices`)).devices;
    expect((await menu(stays!.id)).map((device) => [device.name, device.self, device.online])).toEqual([["laptop-c", true, true], ["server-a", false, true]]);
    expect((await menu(travels!.id)).map((device) => [device.name, device.self, device.online])).toEqual([["server-a", true, true], ["laptop-c", false, true]]);
  });

  it("starts a bot's new thread on the chosen Device and brings its result back to the conversation it was started from", async () => {
    const stays = (await named(laptopC, "Stays"))!;
    const started = await api(laptopC, "POST", `/api/bots/${stays.id}/device-threads`, { device: serverA.id, threadId: stays.threadId, message: "Count the files\nin the downloads folder." });
    expect(started).toMatchObject({ status: 201, device: "server-a", title: "Count the files" });

    await expect.poll(async () => (await named(serverA, "Stays"))?.tasks?.find((task) => task.threadId === started.threadId), POLL).toMatchObject({ title: "Count the files" });
    expect((await lines(serverA, started.threadId)).filter((line) => line.role === "user").map((line) => line.text)).toEqual(["Count the files\nin the downloads folder."]);

    await expect.poll(async () => (await lines(laptopC, stays.threadId)).some((line) => line.role === "user" && line.text?.startsWith(`#Count the files on server-a finished [thread id: ${started.threadId}]:`)), POLL).toBe(true);
    expect((await lines(laptopC, stays.threadId)).some((line) => line.kind === "activity" && line.tool?.name.includes("server-a"))).toBe(true);
  }, 90_000);

  it("refuses a thread with no message, or from a conversation that is not the bot's", async () => {
    const stays = (await named(laptopC, "Stays"))!;
    expect((await api(laptopC, "POST", `/api/bots/${stays.id}/device-threads`, { device: serverA.id, threadId: stays.threadId, message: " " })).status).toBe(400);
    expect((await api(laptopC, "POST", `/api/bots/${stays.id}/device-threads`, { device: serverA.id, threadId: "not-a-thread", message: "Go" })).status).toBe(404);
  });

  it("makes no bot and starts no thread on an offline Device, and names it", async () => {
    const stays = (await named(laptopC, "Stays"))!;
    await serverA.stop();
    await expect.poll(async () => (await api(laptopC, "GET", "/api/devices")).devices.find((device: WireDevice) => !device.self)?.online, { timeout: OFFLINE_WITHIN_MS + 2_000 }).toBe(false);

    const refused = await create("Nowhere", serverA.id);
    expect(refused).toMatchObject({ status: 503, error: expect.stringMatching(recentlyOfflineError("server-a", ", so nothing was changed.")) });
    expect(await named(laptopC, "Nowhere")).toBeUndefined();
    expect(await api(laptopC, "POST", `/api/bots/${stays.id}/device-threads`, { device: serverA.id, threadId: stays.threadId, message: "Go" }))
      .toMatchObject({ status: 503, error: expect.stringMatching(recentlyOfflineError("server-a", ". Online now: laptop-c (this device).")) });

    await serverA.start();
    await expect.poll(async () => (await named(serverA, "Nowhere")), { timeout: 5_000 }).toBeUndefined();
  }, 120_000);
});
