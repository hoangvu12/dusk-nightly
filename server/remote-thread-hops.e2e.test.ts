import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const SOUL = "Sign every reply as the gardener of Desk D.";

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let laptopC: LinkedServer;
let bot: { id: string; threadId: string };

type Turn = { botId: string; threadId?: string; planKey?: string; unplanned?: boolean; system?: string; evidence: Array<{ step?: { tool?: string; arguments?: { title?: string } }; response?: { result?: { isError?: boolean; content?: Array<{ text: string }> } } }> };

const turns = (server: LinkedServer): Turn[] => existsSync(`${server.planPath}.evidence.jsonl`)
  ? readFileSync(`${server.planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Turn) : [];
const turn = (server: LinkedServer, key: string) => turns(server).find((one) => one.planKey === key);
const started = (server: LinkedServer, key: string, title: string) => (turn(server, key)?.evidence.find((entry) => entry.step?.tool === "start_thread" && entry.step.arguments?.title === title)?.response?.result?.content ?? [])
  .map((part) => part.text).join("\n");
const lines = async (server: LinkedServer, threadId: string): Promise<Array<{ role: string; text?: string }>> =>
  ((await runControlDusk(["messages", "--bot", bot.id, "--task", threadId, "--limit", "200", "--url", server.url])) as { messages: Array<{ role: string; text?: string }> }).messages;
const open = (title: string, device: string) => ({ tool: "start_thread", arguments: { title, message: `Research ${title}.`, device } });
const back = { key: "back", match: ["finished [thread id:"], repeat: true, reply: "Read a thread's result." };
const plan = (server: LinkedServer, script: unknown[]) => writeFileSync(server.planPath, JSON.stringify({ [bot.id]: { script } }));

beforeAll(async () => {
  linked = await launchLinkedServers(["desktop-d", "server-a", "laptop-c"], { scripted: true });
  [desktopD, serverA, laptopC] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
  await vi.waitFor(async () => {
    const views = await Promise.all(linked.servers.map(async (server) => (await (await fetch(`${server.url}/api/devices`)).json()) as DevicesView));
    expect(views.every((view) => view.devices.length === 3 && view.devices.every((device) => device.online))).toBe(true);
  }, { timeout: 30_000, interval: 250 });
  const first = ((await (await fetch(`${desktopD.url}/api/bots?messages=0`)).json()) as { bots: Array<{ id: string; threadId: string }> }).bots[0]!;
  bot = { id: first.id, threadId: first.threadId };
  expect((await fetch(`${desktopD.url}/api/bots/${bot.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ soul: SOUL }) })).status).toBe(200);
}, 180_000);

afterAll(async () => {
  await linked?.close();
}, 60_000);

describe("a thread on another Device that starts a thread on a third", () => {
  it("runs there as the bot with its persona from its own Device, and the result comes back to the thread that started it", async () => {
    plan(desktopD, [{ key: "hop-a", match: ["HOPS"], steps: [open("Hop B", "server-a")], reply: "Started Hop B." }, back]);
    plan(serverA, [{ key: "hop-b", match: ["Research Hop B"], steps: [open("Hop C", "laptop-c")], reply: "Started Hop C." }, back]);
    plan(laptopC, [{ key: "hop-c", match: ["Research Hop C"], reply: "Hop C done." }]);
    await runControlDusk(["send", "--bot", bot.id, "--task", bot.threadId, "--text", "HOPS: research this two Devices away", "--url", desktopD.url]);

    await expect.poll(() => started(serverA, "hop-b", "Hop C"), { timeout: 60_000 }).toMatch(/^Started thread #Hop C on laptop-c /);
    await expect.poll(() => turn(laptopC, "hop-c"), { timeout: 60_000 }).toBeDefined();
    const ran = turn(laptopC, "hop-c")!;
    expect(ran.botId).toBe(bot.id);
    expect(ran.system).toContain(SOUL);

    const hopB = turn(serverA, "hop-b")!.threadId!;
    const hopC = /thread id: ([\w-]+)/.exec(started(serverA, "hop-b", "Hop C"))![1]!;
    await expect.poll(async () => (await lines(serverA, hopB)).some((line) => line.role === "user" && line.text === `#Hop C on laptop-c finished [thread id: ${hopC}]:\n\nHop C done.`), { timeout: 60_000 }).toBe(true);
    await expect.poll(() => turns(serverA).some((one) => one.planKey === "back" && one.threadId === hopB), { timeout: 60_000 }).toBe(true);
    await expect.poll(async () => (await lines(desktopD, bot.threadId)).some((line) => line.role === "user" && line.text === `#Hop B on server-a finished [thread id: ${hopB}]:\n\nRead a thread's result.`), { timeout: 60_000 }).toBe(true);
    await runControlDusk(["wait", "--bot", bot.id, "--task", bot.threadId, "--timeout", "60", "--url", desktopD.url]);
    expect([...turns(desktopD), ...turns(serverA), ...turns(laptopC)].some((one) => one.unplanned)).toBe(false);
  }, 240_000);

  it("started back on the bot's own Device, runs there as the bot itself, is listed under the thread that started it, and its result comes back there", async () => {
    plan(desktopD, [
      { key: "hop-back", match: ["HOP BACK"], steps: [open("Hop B2", "server-a")], reply: "Started Hop B2." },
      { key: "hop-d", match: ["Research Hop D"], reply: "Hop D done." }, back,
    ]);
    plan(serverA, [{ key: "hop-b2", match: ["Research Hop B2"], steps: [open("Hop D", "desktop-d")], reply: "Started Hop D." }, back]);
    await runControlDusk(["send", "--bot", bot.id, "--task", bot.threadId, "--text", "HOP BACK: research this here, by way of Server A", "--url", desktopD.url]);

    await expect.poll(() => started(serverA, "hop-b2", "Hop D"), { timeout: 60_000 }).toMatch(/^Started thread #Hop D on desktop-d /);
    const hopB2 = turn(serverA, "hop-b2")!.threadId!;
    const hopD = /thread id: ([\w-]+)/.exec(started(serverA, "hop-b2", "Hop D"))![1]!;
    await expect.poll(() => turn(desktopD, "hop-d"), { timeout: 60_000 }).toBeDefined();
    const ran = turn(desktopD, "hop-d")!;
    expect(ran).toMatchObject({ botId: bot.id, threadId: hopD });
    expect(ran.system).toContain(SOUL);
    expect(ran.system).not.toContain("This thread runs on this device for you");

    const own = ((await (await fetch(`${desktopD.url}/api/bots?messages=0`, { headers: { "x-dusk-own-only": "1" } })).json()) as { bots: Array<{ id: string; tasks: Array<{ threadId: string; hostedOn?: string; parent?: { threadId: string } }> }> })
      .bots.find((one) => one.id === bot.id)!.tasks.find((task) => task.threadId === hopD);
    expect(own).toMatchObject({ parent: { threadId: hopB2 } });
    expect(own?.hostedOn).toBeUndefined();
    const hopBLines = ((await (await fetch(`${serverA.url}/api/threads/${hopB2}/messages?limit=200`)).json()) as { messages: Array<{ threadRef?: { threadId: string; device?: string } }> }).messages;
    expect(hopBLines.map((line) => line.threadRef).filter(Boolean)).toEqual([expect.objectContaining({ threadId: hopD, device: "desktop-d" })]);

    await expect.poll(async () => (await lines(serverA, hopB2)).some((line) => line.role === "user" && line.text === `#Hop D on desktop-d finished [thread id: ${hopD}]:\n\nHop D done.`), { timeout: 60_000 }).toBe(true);
    await expect.poll(() => turns(serverA).some((one) => one.planKey === "back" && one.threadId === hopB2), { timeout: 60_000 }).toBe(true);
    await expect.poll(async () => (await lines(desktopD, bot.threadId)).some((line) => line.text?.startsWith("#Hop B2 on server-a finished")), { timeout: 60_000 }).toBe(true);
    await runControlDusk(["wait", "--bot", bot.id, "--task", bot.threadId, "--timeout", "60", "--url", desktopD.url]);
    expect((await lines(desktopD, bot.threadId)).filter((line) => line.text?.includes("Hop D done."))).toEqual([]);
    expect([...turns(desktopD), ...turns(serverA)].some((one) => one.unplanned)).toBe(false);
  }, 240_000);
});
