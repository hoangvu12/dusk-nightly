import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { runControlDusk } from "../scripts/control-dusk.ts";
import type { MobilePairingResponse, MobileRedeemResponse } from "../shared/mobile-link.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";
import { openSse } from "./testing/sse.ts";

const POLL = { timeout: 30_000, interval: 250 };
const FULL = "phone-full-0123456789";
const CLIENT_ONLY = "phone-client-0123456789";
const ON_BOTH = "phone-both-0123456789";

type Pushed = { token: string; message: { id: string; kind: string; ids?: string } };
const pushed: Pushed[] = [];
let relay: Server;
let linked: LinkedServers;
let serverA: LinkedServer;
let serverB: LinkedServer;

async function api(server: LinkedServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<any> {
  const res = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, ...(await res.json().catch(() => ({})) as object) };
}

async function phone(server: LinkedServer, token: string, scopes: string[]): Promise<void> {
  const pairing = await api(server, "POST", "/api/mobile/pairing", { scopes, companion: [{ url: "http://192.168.1.4:8810", kind: "lan", priority: 30 }] }) as MobilePairingResponse & { status: number };
  expect(pairing.status).toBe(200);
  const redeemed = await api(server, "POST", "/api/mobile/redeem", { secret: pairing.payload.grant.secret, attemptId: `${token}-${server.host}`, device: { name: token, platform: "android" } }) as MobileRedeemResponse;
  const registered = await api(server, "PUT", "/api/mobile/push", { service: "fcm", token, draws: true }, { authorization: `Bearer ${redeemed.token}` });
  expect(registered).toMatchObject({ status: 200, delivering: true });
}

const pushesTo = (token: string, kind: string, id: string) =>
  pushed.filter((one) => one.token === token && one.message.kind === kind && (one.message.id === id || one.message.ids?.split(",").includes(id))).length;

beforeAll(async () => {
  relay = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; }).on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.method === "GET") return res.end(JSON.stringify({ services: ["fcm"], reads: true, badges: true }));
      pushed.push(JSON.parse(body) as Pushed);
      res.end(JSON.stringify({ outcome: "sent" }));
    });
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  linked = await launchLinkedServers(["server-a", "server-b"], { env: { DUSK_PUSH_RELAY: `http://127.0.0.1:${(relay.address() as AddressInfo).port}` } });
  [serverA, serverB] = linked.servers as [LinkedServer, LinkedServer];
  expect((await api(serverA, "PUT", "/api/home", { home: serverA.id })).status).toBe(200);
  await phone(serverA, FULL, ["admin", "client"]);
  await phone(serverA, CLIENT_ONLY, ["client"]);
  await phone(serverA, ON_BOTH, ["admin", "client"]);
  await phone(serverB, ON_BOTH, ["admin", "client"]);
}, 180_000);

afterAll(async () => {
  await linked?.close();
  relay?.close();
}, 60_000);

it("pushes a bot's notification on server B to server A's Full access phones once each, and reading it on A reads it on B and clears it on every phone", async () => {
  const { id: botId } = (await runControlDusk(["new-bot", "--name", "Scout", "--url", serverB.url]) as { bot: { id: string } }).bot;
  const listedOnA = async () => ((await api(serverA, "GET", "/api/bots?messages=0")).bots as Array<{ id: string; threadId: string }>).find((one) => one.id === botId);
  await vi.waitFor(async () => { if (!await listedOnA()) throw new Error("server A does not list server B's bot yet"); }, POLL);
  const { threadId } = (await listedOnA())!;

  const live = await openSse(`${serverA.url}/api/events`);
  try {
    const { id, kind } = await vi.waitFor(async () => {
      expect((await api(serverB, "POST", `/api/bots/${botId}/messages`, { text: "How did it go?", threadId })).status).toBeLessThan(300);
      const frame = await live.until((one) => one.kind === "notify" && one.notification?.botId === botId && one.relayedFrom === serverB.id, 15_000);
      return frame.notification as { id: string; kind: string };
    }, { timeout: 90_000, interval: 0 });

    await expect.poll(() => pushesTo(FULL, kind, id), POLL).toBe(1);
    await expect.poll(() => pushesTo(ON_BOTH, kind, id), POLL).toBe(1);
    expect(((await api(serverA, "GET", "/api/notifications")).notifications as Array<{ id: string }>).map((one) => one.id)).toContain(id);

    const earlier = ((await api(serverB, "GET", "/api/notifications")).notifications as Array<{ id: string; threadId: string; read: boolean }>)
      .filter((one) => one.threadId === threadId && one.id !== id && !one.read);
    for (const one of earlier) expect((await api(serverB, "POST", `/api/notifications/${one.id}/read`)).status).toBe(200);
    expect((await api(serverA, "POST", `/api/notifications/${id}/read`)).status).toBe(200);
    await expect.poll(async () => ((await api(serverB, "GET", "/api/notifications")).notifications as Array<{ id: string; read: boolean }>).find((one) => one.id === id)?.read, POLL).toBe(true);
    await expect.poll(() => pushesTo(FULL, "read", id), POLL).toBe(1);
    await expect.poll(() => pushesTo(ON_BOTH, "read", id), POLL).toBeGreaterThan(0);

    expect(pushesTo(ON_BOTH, kind, id)).toBe(1);
    expect(pushed.filter((one) => one.token === CLIENT_ONLY)).toEqual([]);
  } finally {
    live.close();
  }
}, 180_000);
