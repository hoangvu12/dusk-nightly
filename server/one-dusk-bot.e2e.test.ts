import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";
import { openSse } from "./testing/sse.ts";

const POLL = { timeout: 30_000, interval: 200 };
const OLD_CHAT = "Remember the tomato seeds 4f1a.";

let linked: LinkedServers;
let home: LinkedServer;
let laptopC: LinkedServer;
let serverA: LinkedServer;

type Task = { threadId: string; title: string; archivedAt?: number; hostedOn?: string };
type Listed = { id: string; name: string; threadId: string; defaultBot?: object; hidden?: boolean; color?: string; tasks?: Task[] };

async function api(server: LinkedServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
const shown = async (server: LinkedServer): Promise<Listed[]> => (await api(server, "GET", "/api/bots?messages=0")).body.bots;
const ownRecords = async (server: LinkedServer): Promise<Listed[]> => (await api(server, "GET", "/api/bots?messages=0", undefined, { "x-dusk-own-only": "1" })).body.bots;
const duskBots = async (server: LinkedServer) => (await shown(server)).filter((bot) => bot.defaultBot && !bot.hidden);
async function opened(server: LinkedServer, botId: string, threadId: string): Promise<{ bot: Listed; texts: string[] }> {
  const answer = await api(server, "POST", `/api/bots/${botId}/tasks/${threadId}?messages=50`);
  expect(answer.status).toBe(200);
  return { bot: answer.body.bot, texts: (answer.body.bot.messages as Array<{ text?: string }>).map((message) => message.text ?? "") };
}
const texts = async (server: LinkedServer, botId: string, threadId: string) => (await opened(server, botId, threadId)).texts;
const devices = async (server: LinkedServer): Promise<Array<{ id: string; online: boolean }>> => (await api(server, "GET", "/api/devices")).body.devices;
const failedMoves = (server: LinkedServer) => readFileSync(server.logPath, "utf8").split("\n").filter((line) => line.startsWith("device move: ") && line.includes(" did not move to "));

const homeOutsideBefore = process.env.DUSK_VERIFY_HOME_OUTSIDE;

beforeAll(async () => {
  process.env.DUSK_VERIFY_HOME_OUTSIDE = "1";
  linked = await launchLinkedServers(["home", "laptop-c", "server-a"]);
  [home, laptopC, serverA] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
}, 120_000);

afterAll(async () => {
  await linked?.close();
  if (homeOutsideBefore === undefined) delete process.env.DUSK_VERIFY_HOME_OUTSIDE;
  else process.env.DUSK_VERIFY_HOME_OUTSIDE = homeOutsideBefore;
}, 60_000);

describe("one dusk bot, on Home", () => {
  let oldThread: string;
  let homeDusk: string;

  it("keeps an old Device's dusk bot chats, saved secrets and logins under Home's dusk bot, readable from every app, and removes that bot", async () => {
    const serverADusk = (await ownRecords(serverA)).find((bot) => bot.defaultBot)!;
    oldThread = serverADusk.threadId;
    expect((await api(serverA, "POST", `/api/bots/${serverADusk.id}/messages`, { text: OLD_CHAT, threadId: oldThread })).status).toBeLessThan(300);
    await expect.poll(() => texts(serverA, serverADusk.id, oldThread), POLL).toContain(OLD_CHAT);
    expect((await api(serverA, "POST", "/api/saved-secrets", { label: "Shop API key", bots: [serverADusk.id], value: "fake-shop-key-7c2e" })).status).toBe(200);
    expect((await api(serverA, "POST", "/api/logins", { site: "example.com", username: "owner", password: "fake-password-5d1a", bots: [serverADusk.id] })).status).toBe(201);
    homeDusk = (await ownRecords(home)).find((bot) => bot.defaultBot)!.id;

    expect((await api(home, "PUT", "/api/home", { home: home.id })).status).toBe(200);

    await expect.poll(async () => (await ownRecords(serverA)).filter((bot) => bot.defaultBot || bot.id === serverADusk.id), POLL).toEqual([]);
    for (const server of [home, laptopC, serverA]) {
      await expect.poll(async () => (await shown(server)).find((bot) => bot.id === homeDusk)?.tasks?.find((task) => task.threadId === oldThread), POLL)
        .toMatchObject({ hostedOn: serverA.id, archivedAt: expect.any(Number) });
      expect(await opened(server, homeDusk, oldThread)).toMatchObject({ bot: { id: homeDusk, threadId: oldThread }, texts: expect.arrayContaining([OLD_CHAT]) });
    }
    expect((await api(home, "GET", "/api/saved-secrets")).body.secrets).toMatchObject([{ label: "Shop API key", bots: [homeDusk] }]);
    expect((await api(home, "GET", "/api/logins")).body.logins).toMatchObject([{ username: "owner", bots: [homeDusk] }]);
  }, 120_000);

  it("leaves a fresh Device joining Home with no dusk bot of its own, also after a restart", async () => {
    await expect.poll(async () => (await ownRecords(laptopC)).filter((bot) => bot.defaultBot), POLL).toEqual([]);
    await laptopC.stop();
    await laptopC.start();
    expect((await ownRecords(laptopC)).filter((bot) => bot.defaultBot)).toEqual([]);
  }, 120_000);

  it("shows exactly one dusk bot, Home's, on every app", async () => {
    for (const server of [home, laptopC, serverA]) {
      await expect.poll(async () => (await duskBots(server)).map((bot) => bot.id), POLL).toEqual([homeDusk]);
    }
  }, 60_000);

  it("opens a thread Nova started on another Device as Nova's, from every app, and it still runs there", async () => {
    const { bot: nova } = (await api(home, "POST", "/api/bots", { name: "Nova" })).body as { bot: Listed };
    const live = await Promise.all([home, laptopC].map((server) => openSse(`${server.url}/api/events`)));
    const started = await api(home, "POST", `/api/bots/${nova.id}/device-threads`, { device: serverA.id, threadId: nova.threadId, message: "UI cards: implement-spec" });
    expect(started.status).toBe(201);
    const threadId = started.body.threadId as string;
    const novaWithThread = (frame: { kind: string; bot?: Listed }) => frame.kind === "bot" && frame.bot?.id === nova.id && frame.bot.name === "Nova"
      && Boolean(frame.bot.tasks?.some((task) => task.threadId === threadId && task.hostedOn === serverA.id));
    for (const stream of live) {
      await stream.until(novaWithThread, 30_000);
      stream.close();
    }

    for (const server of [home, serverA, laptopC]) {
      await expect.poll(async () => (await shown(server)).find((bot) => bot.id === nova.id)?.tasks?.find((task) => task.threadId === threadId), POLL)
        .toMatchObject({ title: "UI cards: implement-spec", hostedOn: serverA.id });
      const listed = await shown(server);
      expect(listed.filter((bot) => bot.tasks?.some((task) => task.threadId === threadId)).map((bot) => bot.id)).toEqual([nova.id]);
      expect(listed.filter((bot) => bot.hidden)).toEqual([]);
      expect(await opened(server, nova.id, threadId)).toMatchObject({ bot: { id: nova.id, name: "Nova", color: nova.color, threadId }, texts: expect.arrayContaining(["UI cards: implement-spec"]) });
    }

    const reply = `From Laptop C's app ${Date.now()}`;
    expect((await api(laptopC, "POST", `/api/bots/${nova.id}/messages`, { text: reply, threadId })).status).toBeLessThan(300);
    await expect.poll(() => texts(home, nova.id, threadId), POLL).toContain(reply);
    expect((await ownRecords(home)).find((bot) => bot.id === nova.id)?.tasks?.map((task) => task.threadId)).not.toContain(threadId);
  }, 180_000);

  it("moves the dusk bot, with its chats, to a cleaned-up Device chosen as the new Home, trying again only once that Device has been away", async () => {
    const homeChat = `Water the basil ${Date.now()}`;
    const ownThread = (await ownRecords(home)).find((bot) => bot.id === homeDusk)!.threadId;
    expect((await api(home, "POST", `/api/bots/${homeDusk}/messages`, { text: homeChat, threadId: ownThread })).status).toBeLessThan(300);
    await expect.poll(() => texts(home, homeDusk, ownThread), POLL).toContain(homeChat);

    const laptopCBots = join(laptopC.dataDir, "bots.json");
    const before = readFileSync(laptopCBots, "utf8");
    const tailnet = join(dirname(dirname(laptopC.dataDir)), "tailnet.json");
    const laptopCOnline = (online: boolean) => {
      const { nodes } = JSON.parse(readFileSync(tailnet, "utf8")) as { nodes: Array<{ host: string; online?: boolean }> };
      writeFileSync(tailnet, JSON.stringify({ nodes: nodes.map((node) => (node.host === laptopC.host ? { ...node, online } : node)) }));
    };
    const homeRecord = (JSON.parse(readFileSync(join(home.dataDir, "bots.json"), "utf8")) as Listed[]).find((bot) => bot.id === homeDusk)!;
    await laptopC.stop();
    writeFileSync(laptopCBots, JSON.stringify([...JSON.parse(before), { ...homeRecord, defaultBot: undefined, chiefOfStaff: undefined, name: "Same id" }]));
    await laptopC.start();
    await expect.poll(async () => (await devices(home)).find((device) => device.id === laptopC.id)?.online, POLL).toBe(true);

    expect((await api(home, "PUT", "/api/home", { home: laptopC.id })).status).toBe(200);
    await expect.poll(async () => (await api(home, "GET", `/api/device-moves/${homeDusk}`)).body.move, { ...POLL, timeout: 60_000 }).toMatchObject({ state: "failed" });
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    expect(failedMoves(home)).toHaveLength(1);

    expect((await api(laptopC, "DELETE", `/api/bots/${homeDusk}`)).status).toBeLessThan(300);
    expect(failedMoves(home)).toHaveLength(1);
    laptopCOnline(false);
    await expect.poll(async () => (await devices(home)).find((device) => device.id === laptopC.id)?.online, POLL).toBe(false);
    laptopCOnline(true);

    await expect.poll(async () => (await ownRecords(laptopC)).filter((bot) => bot.defaultBot).map((bot) => bot.id), { ...POLL, timeout: 90_000 }).toEqual([homeDusk]);
    for (const server of [home, laptopC, serverA]) {
      await expect.poll(async () => (await duskBots(server)).map((bot) => bot.id), POLL).toEqual([homeDusk]);
      expect(await texts(server, homeDusk, ownThread)).toContain(homeChat);
      expect(await texts(server, homeDusk, oldThread)).toContain(OLD_CHAT);
    }
    expect((await ownRecords(home)).find((bot) => bot.id === homeDusk)).toMatchObject({ movedTo: { state: "moved", team: { id: laptopC.id } } });
  }, 180_000);
});
