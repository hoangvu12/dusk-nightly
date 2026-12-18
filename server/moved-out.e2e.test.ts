import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { runControlDusk } from "../scripts/control-dusk.ts";
import { OWN_ONLY_HEADER } from "./device-bots/serve.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const POLL = { timeout: 60_000, interval: 250 };
const OWN_ONLY = { [OWN_ONLY_HEADER]: "1" };

type Bot = { id: string; threadId: string; name: string };
type Turn = { planKey?: string; evidence: Array<{ step?: unknown; response?: { result?: { content: Array<{ text: string }>; isError?: boolean } } }> };
type Entry = { key: string; match: string[]; repeat?: boolean; steps?: unknown[]; reply?: string };

let linked: LinkedServers;
let homeC: LinkedServer;
let deviceA: LinkedServer;
let deviceB: LinkedServer;
const plans = new Map<LinkedServer, Record<string, { script: Entry[] }>>();

async function api(server: LinkedServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
const newBot = async (server: LinkedServer, name: string): Promise<Bot> => (await api(server, "POST", "/api/bots", { name })).body.bot;
const ownBot = async (server: LinkedServer, id: string) => ((await api(server, "GET", "/api/bots?messages=0", undefined, OWN_ONLY)).body.bots as any[]).find((bot) => bot.id === id);
const said = async (server: LinkedServer, threadId: string) => ((await api(server, "GET", `/api/threads/${threadId}/messages`)).body?.messages ?? []).map((line: { text?: string }) => line.text);

async function move(bot: Bot, from: LinkedServer, to: LinkedServer): Promise<void> {
  expect((await api(from, "POST", `/api/device-moves/${bot.id}`, { deviceId: to.id })).status).toBe(202);
  await vi.waitFor(async () => { if ((await api(from, "GET", `/api/device-moves/${bot.id}`)).body.move?.state !== "moved") throw new Error(`${bot.name} has not moved yet`); }, POLL);
}

async function says(server: LinkedServer, bot: Bot, key: string, steps: unknown[]): Promise<Array<{ text: string; error: boolean }>> {
  const plan = plans.get(server) ?? {};
  plans.set(server, plan);
  (plan[bot.id] ??= { script: [{ key: "anything-else", match: [], repeat: true, reply: "Nothing to add." }] }).script.unshift({ key, match: [key], steps, reply: `${key} done.` });
  writeFileSync(server.planPath, JSON.stringify(plan));
  const evidence = `${server.planPath}.evidence.jsonl`;
  const turns = (): Turn[] => existsSync(evidence) ? readFileSync(evidence, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Turn) : [];
  expect((await api(server, "POST", `/api/bots/${bot.id}/messages`, { text: key })).status).toBeLessThan(300);
  await vi.waitFor(() => { if (!turns().some((one) => one.planKey === key)) throw new Error(`${bot.name} has not taken the ${key} turn`); }, POLL);
  await runControlDusk(["wait", "--bot", bot.id, "--task", bot.threadId, "--timeout", "60", "--url", server.url]);
  return turns().find((one) => one.planKey === key)!.evidence.flatMap((entry) => entry.step && entry.response?.result
    ? [{ text: entry.response.result.content.map((part) => part.text).join("\n"), error: entry.response.result.isError === true }] : []);
}

beforeAll(async () => {
  linked = await launchLinkedServers(["home-c", "device-a", "device-b"], { scripted: true });
  [homeC, deviceA, deviceB] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
  expect((await api(homeC, "PUT", "/api/home", { home: homeC.id })).status).toBe(200);
}, 120_000);

afterAll(async () => {
  await linked?.close();
}, 60_000);

describe("a bot that moved to another Device leaves no copy behind", () => {
  it("forwards its messages there, says where it lives to an ask meant for this Device, and starts a thread for it on the Device it left", async () => {
    const kite = await newBot(deviceA, "Kite");
    await move(kite, deviceA, deviceB);
    expect(await ownBot(deviceA, kite.id)).toBeUndefined();
    expect(await api(deviceA, "POST", `/api/bots/${kite.id}/messages`, { text: "Still there?" }, OWN_ONLY)).toEqual({ status: 409, body: { error: "Kite lives on device-b now." } });

    expect((await api(deviceA, "POST", `/api/bots/${kite.id}/messages`, { text: "Forwarded hello 6a1f" })).status).toBe(202);
    await vi.waitFor(async () => { if (!(await said(deviceB, kite.threadId)).includes("Forwarded hello 6a1f")) throw new Error("the message has not reached device-b"); }, POLL);
    await runControlDusk(["wait", "--bot", kite.id, "--task", kite.threadId, "--timeout", "60", "--url", deviceB.url]);

    expect((await api(deviceB, "PATCH", `/api/bots/${kite.id}`, { approvalMode: "full", applyToAllThreads: true })).status).toBe(200);
    const [started] = await says(deviceB, kite, "Open a thread on device-a 2d7e", [{ tool: "start_thread", arguments: { title: "Shelf count", message: "Count the shelves.", device: "device-a" } }]);
    expect(started).toMatchObject({ error: false, text: expect.stringMatching(/^Started thread #Shelf count on device-a \[thread id: [\w-]+\]/) });
  }, 240_000);

  it("moves back by the move itself, and leaves no copy on the Device it left the second time", async () => {
    const wren = await newBot(deviceA, "Wren");
    await move(wren, deviceA, deviceB);
    await move(wren, deviceB, deviceA);
    expect(await ownBot(deviceA, wren.id)).toMatchObject({ name: "Wren" });
    expect((await ownBot(deviceA, wren.id)).movedTo).toBeUndefined();
    expect(await ownBot(deviceB, wren.id)).toBeUndefined();
    expect((await api(deviceA, "POST", `/api/bots/${wren.id}/messages`, { text: "Back home 4c1d" }, OWN_ONLY)).status).toBe(202);
  }, 240_000);

  it("keeps the bot's webhook on the Device it left, and its address takes events again once the bot moves back", async () => {
    const plover = await newBot(deviceA, "Plover");
    const { webhook, credential } = (await api(deviceA, "POST", "/api/webhooks", { name: "Parcel feed", prompt: "Note the parcel.", botId: plover.id })).body;
    const post = (key: string) => fetch(credential.url, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify({ parcel: key }) });
    expect((await post("before")).status).toBe(202);
    await move(plover, deviceA, deviceB);
    await move(plover, deviceB, deviceA);
    expect(((await api(deviceA, "GET", "/api/webhooks")).body.webhooks as Array<{ id: string; enabled: boolean }>).find((one) => one.id === webhook.id)).toMatchObject({ enabled: true });
    expect((await post("after")).status).toBe(202);
  }, 240_000);

  it("turns a copy an earlier version left behind into a moved-out entry when the server starts", async () => {
    const gull = await newBot(deviceA, "Gull");
    await deviceA.stop();
    const file = join(deviceA.dataDir, "bots.json");
    const bots = (JSON.parse(readFileSync(file, "utf8")) as Array<{ id: string }>)
      .map((bot) => bot.id === gull.id ? { ...bot, hidden: true, movedTo: { team: { id: deviceB.id, name: "device-b" }, state: "moved", at: Date.now() } } : bot);
    writeFileSync(file, JSON.stringify(bots));
    await deviceA.start();
    expect(await ownBot(deviceA, gull.id)).toBeUndefined();
    expect(await api(deviceA, "POST", `/api/bots/${gull.id}/messages`, { text: "Still there?" }, OWN_ONLY)).toEqual({ status: 409, body: { error: "Gull lives on device-b now." } });
  }, 240_000);
});
