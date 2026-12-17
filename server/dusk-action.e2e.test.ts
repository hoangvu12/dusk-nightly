import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { runControlDusk } from "../scripts/control-dusk.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAAfake\n-----END OPENSSH PRIVATE KEY-----";
const homeOutsideBefore = process.env.DUSK_VERIFY_HOME_OUTSIDE;

let linked: LinkedServers;
let laptopC: LinkedServer;
let serverA: LinkedServer;
let duskBot: { id: string; threadId: string };
let scout: { id: string; threadId: string };

type Card = { tool?: string; title: string; subtitle: string; requestId: string; answered?: string };

async function api(server: LinkedServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
const ownBots = async (server: LinkedServer) => (await api(server, "GET", "/api/bots?messages=0", undefined, { "x-dusk-own-only": "1" })).body.bots as Array<{ id: string; name: string; threadId: string; defaultBot?: unknown; tasks?: Array<{ threadId: string; title: string }> }>;
const computers = async () => ((await api(serverA, "GET", "/api/computers")).body.computers as Array<{ name: string }>).map((one) => one.name);
const openCard = async () => ((await api(serverA, "GET", `/api/threads/${duskBot.threadId}/messages?limit=200`)).body.messages as Array<{ card?: Card }>)
  .map((message) => message.card).find((card) => card?.tool === "dusk_action" && !card.answered);

async function duskBotTurn(key: string, steps: unknown[]): Promise<string[]> {
  writeFileSync(serverA.planPath, JSON.stringify({ [duskBot.id]: { script: [{ key, match: [key], steps, reply: `${key} done.`, timeoutMs: 90_000 }] } }));
  const sent = await api(serverA, "POST", `/api/bots/${duskBot.id}/messages`, { text: `${key}: over to you.`, threadId: duskBot.threadId });
  expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
  const evidence = `${serverA.planPath}.evidence.jsonl`;
  const turn = () => existsSync(evidence)
    ? readFileSync(evidence, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)).find((entry) => entry.planKey === key) : undefined;
  await expect.poll(() => turn() !== undefined, { timeout: 90_000 }).toBe(true);
  await runControlDusk(["wait", "--bot", duskBot.id, "--task", duskBot.threadId, "--timeout", "60", "--url", serverA.url]);
  return turn().evidence.filter((entry: any) => entry?.step).map((entry: any) => String(entry.response.result?.content?.[0]?.text ?? entry.response.error?.message ?? ""));
}

beforeAll(async () => {
  process.env.DUSK_VERIFY_HOME_OUTSIDE = "1";
  linked = await launchLinkedServers(["desktop-d", "laptop-c", "server-a"], { scripted: true });
  [, laptopC, serverA] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
  expect((await api(serverA, "PUT", "/api/home", { home: serverA.id })).status).toBe(200);
  scout = (await api(laptopC, "POST", "/api/bots", { name: "Scout" })).body.bot;
  duskBot = (await ownBots(serverA)).find((bot) => bot.defaultBot)!;
  expect((await api(serverA, "PATCH", `/api/bots/${duskBot.id}`, { approvalMode: "ask", applyToAllThreads: true })).status).toBe(200);
  await vi.waitFor(async () => {
    if (!(await api(serverA, "GET", "/api/bots?messages=0")).body.bots.some((bot: { id: string }) => bot.id === scout.id)) throw new Error("Scout is not listed on Home yet");
  }, { timeout: 20_000, interval: 100 });
}, 120_000);

afterAll(async () => {
  await linked?.close();
  if (homeOutsideBefore === undefined) delete process.env.DUSK_VERIFY_HOME_OUTSIDE;
  else process.env.DUSK_VERIFY_HOME_OUTSIDE = homeOutsideBefore;
}, 60_000);

describe("dusk_action", () => {
  it("is refused adding an SSH computer, which takes a secret, and told where the person does it", async () => {
    const [found, refused] = await duskBotTurn("T30-SSH", [
      { tool: "dusk_action", arguments: { search: "add ssh computer" } },
      { tool: "dusk_action", arguments: { action: "computer-host.add-ssh", input: { kind: "ssh", name: "Build box", address: "me@10.0.0.9", login: "key", secret: KEY } }, expectError: true },
    ]);
    expect(found).toContain("computer-host.add-ssh: Add an SSH computer (the person's to do, in Settings → Computer → Add a computer");
    expect(refused).toContain("is the person's to do, never a bot's");
    expect(refused).toContain("Settings → Computer → Add a computer");
    expect(await openCard()).toBeUndefined();
    expect(await computers()).not.toContain("Build box");
  }, 120_000);

  it("turns a bot's browser on only after the person approves the card naming that bot", async () => {
    const turn = duskBotTurn("T30-BROWSER-ON", [
      { tool: "dusk_action", arguments: { action: "bot.set-browser", input: { id: scout.id, browser: true } } },
    ]);
    await expect.poll(openCard, { timeout: 60_000 }).toBeDefined();
    const card = (await openCard())!;
    expect(card.title).toBe("Turn a bot's browser on or off");
    expect(card.subtitle).toContain("bot: Scout");
    expect(card.subtitle).not.toContain(scout.id);
    expect((await api(serverA, "POST", `/api/threads/${duskBot.threadId}/respond`, { requestId: card.requestId, behavior: "allow" })).status).toBeLessThan(300);
    const [on] = await turn;
    expect(on).toContain("Turn a bot's browser on or off: done.");
    expect((await ownBots(laptopC)).find((bot) => bot.id === scout.id)).toMatchObject({ browser: true });
  }, 120_000);

  it("renames a thread on another Device at once, with no card", async () => {
    const threadId: string = (await api(laptopC, "POST", `/api/bots/${scout.id}/tasks`, { title: "Draft" })).body.task.threadId;
    const [renamed] = await duskBotTurn("T30-RENAME", [
      { tool: "dusk_action", arguments: { action: "thread.set-title", input: { id: scout.id, threadId, title: "Launch plan" } } },
    ]);
    expect(renamed).toContain("Rename a thread: done.");
    expect((await ownBots(laptopC)).find((bot) => bot.id === scout.id)!.tasks!.find((task) => task.threadId === threadId)!.title).toBe("Launch plan");
    expect(await openCard()).toBeUndefined();
  }, 120_000);

  it("changes a bot that lives on another Device", async () => {
    const [renamed] = await duskBotTurn("T30-BOT", [
      { tool: "dusk_action", arguments: { action: "bot.set-color", input: { id: scout.id, color: "teal" } } },
    ]);
    expect(renamed).toContain("Change a bot's colour: done.");
    expect((await ownBots(laptopC)).find((bot) => bot.id === scout.id)).toMatchObject({ color: "teal" });
    expect((await ownBots(serverA)).some((bot) => bot.id === scout.id)).toBe(false);
  }, 120_000);

  it("turns a bot's browser off at once, with no card", async () => {
    const [off] = await duskBotTurn("T30-BROWSER-OFF", [
      { tool: "dusk_action", arguments: { action: "bot.set-browser", input: { id: scout.id, browser: false } } },
    ]);
    expect(off).toContain("Turn a bot's browser on or off: done.");
    expect((await ownBots(laptopC)).find((bot) => bot.id === scout.id)).toMatchObject({ browser: false });
    expect(await openCard()).toBeUndefined();
  }, 120_000);

  it("is refused answering an approval card, and told where the person does it", async () => {
    const [refused] = await duskBotTurn("T30-CARD", [
      { tool: "dusk_action", arguments: { action: "card.respond", input: { id: duskBot.threadId, requestId: "abcdefghijklmnop", behavior: "allow" } }, expectError: true },
    ]);
    expect(refused).toContain("is the person's to do, never a bot's");
    expect(refused).toContain("Approval card in the chat");
  }, 120_000);

  it("calls a POST route that takes only JSON with its method, content type and body", async () => {
    const plain = await fetch(`${serverA.url}/api/local-computer/interrupt`, { method: "POST" });
    expect(plain.status).toBe(415);
    const [stopped] = await duskBotTurn("T30-JSON", [
      { tool: "dusk_action", arguments: { action: "local-computer.interrupt", input: {} } },
    ]);
    expect(stopped).toContain("Stop every bot using this computer: done.\n{\"ok\":true}");
  }, 120_000);
});
