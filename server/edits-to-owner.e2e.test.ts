import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { launchLinkedServers, recentlyOfflineError, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";
import { openSse } from "./testing/sse.ts";

const POLL = { timeout: 20_000, interval: 100 };
const SOUL = "Answer in haiku, always 3f9a.";
const homeOutsideBefore = process.env.DUSK_VERIFY_HOME_OUTSIDE;

let linked: LinkedServers;
let desktopD: LinkedServer;
let laptopC: LinkedServer;
let serverA: LinkedServer;
let duskBot: { id: string; threadId: string };
let scout: { id: string; threadId: string };

type Listed = { id: string; name: string; threadId: string; defaultBot?: unknown };

async function api(server: LinkedServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
const bots = async (server: LinkedServer, headers?: Record<string, string>): Promise<Listed[]> => (await api(server, "GET", "/api/bots?messages=0", undefined, headers)).body.bots;
const ownBots = (server: LinkedServer) => bots(server, { "x-dusk-own-only": "1" });
const nameOn = async (server: LinkedServer, id: string) => (await bots(server)).find((bot) => bot.id === id)?.name;

function indexedName(id: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const req = request({ host: serverA.address, port: linked.linkPort, path: "/link/index-read", method: "POST", localAddress: desktopD.address,
      headers: { "content-type": "application/json", "x-dusk-device": desktopD.id } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve((JSON.parse(Buffer.concat(chunks).toString("utf8")).bots as Listed[]).find((bot) => bot.id === id)?.name));
    });
    req.on("error", reject);
    req.end(JSON.stringify({ after: 0, waitMs: 0 }));
  });
}

async function duskBotTurn(key: string, steps: unknown[]): Promise<string[]> {
  writeFileSync(serverA.planPath, JSON.stringify({ [duskBot.id]: { script: [{ key, match: [key], steps, reply: `${key} done.` }] } }));
  const sent = await api(serverA, "POST", `/api/bots/${duskBot.id}/messages`, { text: `${key}: change Scout for me.`, threadId: duskBot.threadId });
  expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
  const evidence = `${serverA.planPath}.evidence.jsonl`;
  const turn = () => existsSync(evidence)
    ? readFileSync(evidence, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)).find((entry) => entry.planKey === key) : undefined;
  await expect.poll(() => turn() !== undefined, { timeout: 30_000 }).toBe(true);
  return turn().evidence.filter((entry: any) => entry?.step).map((entry: any) => String(entry.response.result?.content?.[0]?.text ?? entry.response.error?.message ?? ""));
}

beforeAll(async () => {
  process.env.DUSK_VERIFY_HOME_OUTSIDE = "1";
  linked = await launchLinkedServers(["desktop-d", "laptop-c", "server-a"], { scripted: true });
  [desktopD, laptopC, serverA] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
  expect((await api(desktopD, "PUT", "/api/home", { home: serverA.id })).status).toBe(200);
  scout = (await api(laptopC, "POST", "/api/bots", { name: "Scout" })).body.bot;
  expect((await api(laptopC, "PATCH", `/api/bots/${scout.id}`, { soul: SOUL })).status).toBe(200);
  await vi.waitFor(async () => { if (await indexedName(scout.id) !== "Scout") throw new Error("Scout is not in the Index yet"); }, POLL);
  duskBot = (await ownBots(serverA)).find((bot) => bot.defaultBot)!;
  expect(duskBot).toBeTruthy();
}, 120_000);

afterAll(async () => {
  await linked?.close();
  if (homeOutsideBefore === undefined) delete process.env.DUSK_VERIFY_HOME_OUTSIDE;
  else process.env.DUSK_VERIFY_HOME_OUTSIDE = homeOutsideBefore;
}, 60_000);

describe("every edit goes to its Owner", () => {
  it("dusk bot on Home reads and renames a bot that lives on another Device, and the Owner's store and the Index show the new name", async () => {
    const [read, renamed] = await duskBotTurn("T24-RENAME", [
      { tool: "manage_dusk", arguments: { bot: "Scout" } },
      { tool: "dusk_action", arguments: { action: "bot.set-name", input: { id: scout.id, name: "Ranger" } } },
    ]);
    expect(read).toContain(`@Scout (id ${scout.id})`);
    expect(read).toContain(SOUL);
    expect(renamed).toContain("Rename a bot: done.");
    expect((await ownBots(laptopC)).find((bot) => bot.id === scout.id)?.name).toBe("Ranger");
    await expect.poll(() => indexedName(scout.id), POLL).toBe("Ranger");
    for (const server of [serverA, desktopD]) expect((await ownBots(server)).some((bot) => bot.id === scout.id)).toBe(false);
  }, 60_000);

  it("two apps editing the same bot at once both reach its Owner, and every Device ends on the Owner's last write with no copy elsewhere", async () => {
    const live = await openSse(`${laptopC.url}/api/events`);
    const [fromDesktopD, fromServerA] = await Promise.all([
      api(desktopD, "PATCH", `/api/bots/${scout.id}`, { name: "Alpha" }),
      api(serverA, "PATCH", `/api/bots/${scout.id}`, { name: "Beta" }),
    ]);
    expect([fromDesktopD.status, fromServerA.status]).toEqual([200, 200]);
    await live.until((frame) => frame.kind === "bot" && frame.bot?.id === scout.id && frame.bot.name === "Alpha", 10_000);
    await live.until((frame) => frame.kind === "bot" && frame.bot?.id === scout.id && frame.bot.name === "Beta", 10_000);
    const lastOnOwner = live.frames.filter((frame) => frame.kind === "bot" && frame.bot?.id === scout.id).at(-1).bot.name;
    live.close();
    expect((await ownBots(laptopC)).find((bot) => bot.id === scout.id)?.name).toBe(lastOnOwner);
    await expect.poll(() => indexedName(scout.id), POLL).toBe(lastOnOwner);
    for (const server of [serverA, desktopD]) {
      await expect.poll(() => nameOn(server, scout.id), POLL).toBe(lastOnOwner);
      expect((await ownBots(server)).some((bot) => bot.id === scout.id)).toBe(false);
    }
  }, 60_000);

  it("an edit to a bot on an offline Device fails with the reason and changes nothing", async () => {
    const before = await nameOn(laptopC, scout.id);
    await laptopC.stop();
    try {
      const fromApp = await api(desktopD, "PATCH", `/api/bots/${scout.id}`, { name: "Lost" });
      expect(fromApp.status).toBe(503);
      expect(fromApp.body.error).toMatch(recentlyOfflineError("laptop-c", ", so nothing was changed."));
      const [fromDuskBot] = await duskBotTurn("T24-OFFLINE", [
        { tool: "dusk_action", arguments: { action: "bot.set-name", input: { id: scout.id, name: "Lost" } }, expectError: true },
      ]);
      expect(fromDuskBot).toMatch(recentlyOfflineError("laptop-c", ", so nothing was changed."));
      expect(await indexedName(scout.id)).toBe(before);
    } finally {
      await laptopC.start();
    }
    expect(await nameOn(laptopC, scout.id)).toBe(before);
    await expect.poll(() => nameOn(desktopD, scout.id), POLL).toBe(before);
  }, 120_000);
});
