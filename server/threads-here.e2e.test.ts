import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { OFFLINE_WITHIN_MS } from "./device-link/link.ts";
import { THREAD_DEPTH_REFUSAL } from "./host/self-threads.ts";
import { launchLinkedServers, recentlyOfflineError, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const TESTING = join(dirname(fileURLToPath(import.meta.url)), "testing");
const PI_MODELS = "iroha/gpt-6.3-astra,iroha/gpt-6.3-mini,openai/gpt-4o";

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let bot: { id: string; threadId: string };

type Task = { threadId: string; title: string; busy?: boolean; openedBy?: { botId: string; threadId?: string }; modelSelection?: { instanceId: string; model: string } };
type Line = { role: string; kind: string; text?: string };
type Turn = { botId: string; threadId?: string; planKey?: string; unplanned?: boolean; prompt: unknown; evidence: Array<{ step?: { tool?: string; arguments?: { title?: string } }; response?: { result?: { isError?: boolean; content?: Array<{ text: string }> } } }> };

const tasks = async (): Promise<Task[]> => ((await (await fetch(`${desktopD.url}/api/bots?messages=0`)).json()) as { bots: Array<{ id: string; tasks: Task[] }> }).bots.find((one) => one.id === bot.id)!.tasks;
const task = async (title: string) => (await tasks()).find((one) => one.title === title);
const lines = async (threadId: string): Promise<Line[]> =>
  ((await runControlDusk(["messages", "--bot", bot.id, "--task", threadId, "--limit", "200", "--url", desktopD.url])) as { messages: Line[] }).messages;
const turns = (server = desktopD): Turn[] => existsSync(`${server.planPath}.evidence.jsonl`)
  ? readFileSync(`${server.planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Turn) : [];
const toolText = (key: string, title: string, server = desktopD) => {
  const step = turns(server).find((turn) => turn.planKey === key)?.evidence.find((entry) => entry.step?.tool === "start_thread" && entry.step.arguments?.title === title);
  return { error: step?.response?.result?.isError === true, text: (step?.response?.result?.content ?? []).map((part) => part.text).join("\n") };
};
const open = (title: string, extra: Record<string, unknown> = {}, expectError = false) =>
  ({ tool: "start_thread", arguments: { title, message: `Research ${title}.`, ...extra }, expectError });

async function engines(server: LinkedServer, instances: Record<string, unknown>): Promise<void> {
  await server.stop();
  writeFileSync(join(server.dataDir, "config.json"), JSON.stringify({ language: "en", instances }));
  await server.start();
}

async function ask(text: string, script: unknown[]): Promise<void> {
  writeFileSync(desktopD.planPath, JSON.stringify({ [bot.id]: { script } }));
  await runControlDusk(["send", "--bot", bot.id, "--task", bot.threadId, "--text", text, "--url", desktopD.url]);
}

beforeAll(async () => {
  linked = await launchLinkedServers(["desktop-d", "server-a"], { scripted: true });
  [desktopD, serverA] = linked.servers as [LinkedServer, LinkedServer];
  await engines(desktopD, {
    claude: { driver: "claudeAgent", displayName: "Fixture", config: { cli: join(TESTING, "fake-claude-cli.ts") }, environment: { FAKE_CLAUDE_ROOM_PLAN: desktopD.planPath } },
    codex: { driver: "codex", displayName: "Fixture Codex", config: { cli: join(TESTING, "fake-codex-app-server.ts") } },
    pi: { driver: "piAgent", displayName: "Fixture Pi", config: { cli: join(TESTING, "fake-pi-cli.ts"), fullAuto: true }, environment: { FAKE_PI_MODELS: PI_MODELS } },
  });
  await vi.waitFor(async () => {
    const views = await Promise.all(linked.servers.map(async (server) => (await (await fetch(`${server.url}/api/devices`)).json()) as DevicesView));
    expect(views.every((view) => view.devices.every((device) => device.online))).toBe(true);
  }, { timeout: 20_000, interval: 250 });
  await vi.waitFor(async () => {
    const { instances } = (await (await fetch(`${desktopD.url}/api/instances`)).json()) as { instances: Array<{ instanceId: string; models: { options: Array<{ id: string }> } }> };
    const offered = (id: string) => instances.find((one) => one.instanceId === id)?.models.options.map((option) => option.id) ?? [];
    expect(offered("pi")).toContain("iroha/gpt-6.3-astra");
    expect(offered("codex")).toContain("gpt-fake-default");
  }, { timeout: 30_000, interval: 250 });
  const first = ((await (await fetch(`${desktopD.url}/api/bots?messages=0`)).json()) as { bots: Array<{ id: string; threadId: string }> }).bots[0]!;
  bot = { id: first.id, threadId: first.threadId };
}, 180_000);

afterAll(async () => {
  await linked?.close();
}, 60_000);

describe("start_thread from a bot's own chat", () => {
  it("opens threads on two other engines here, named by this Device or by none, and each result comes back and resumes the bot", async () => {
    await ask("ORCHESTRATE: research this on Codex and on Pi, one thread each", [
      { key: "orchestrate", match: ["ORCHESTRATE"], steps: [
        open("Codex research", { model_selection: { instanceId: "codex", model: "gpt-fake-default" } }),
        open("Pi research", { device: "desktop-d", model_selection: { instanceId: "pi", model: "gpt-6.3-astra" } }),
        open("Wrong model", { model_selection: { instanceId: "pi", model: "gpt-6.3-astro" } }, true),
      ], reply: "Started both." },
      { key: "back", match: ["finished [thread id:"], repeat: true, reply: "Read a thread's result." },
    ]);
    await expect.poll(() => turns().some((turn) => turn.planKey === "orchestrate" || turn.unplanned), { timeout: 60_000 }).toBe(true);
    await expect.poll(async () => (await lines(bot.threadId)).filter((line) => line.role === "user" && line.text?.includes("finished [thread id:")).length, { timeout: 60_000 }).toBe(2);
    await runControlDusk(["wait", "--bot", bot.id, "--task", bot.threadId, "--timeout", "60", "--url", desktopD.url]);

    const codex = toolText("orchestrate", "Codex research");
    const pi = toolText("orchestrate", "Pi research");
    const wrong = toolText("orchestrate", "Wrong model");
    expect(codex).toMatchObject({ error: false, text: expect.stringMatching(/^Opened thread #Codex research on yourself \[thread id: [\w-]+\]\. It is running now\./) });
    expect(pi).toMatchObject({ error: false, text: expect.stringMatching(/^Opened thread #Pi research on yourself here on desktop-d, this device \[thread id: [\w-]+\]\./) });
    expect(wrong.error).toBe(true);
    expect(wrong.text).toContain('model "gpt-6.3-astro" is not offered by instance "pi"; it offers "iroha/gpt-6.3-astra", ');

    const codexTask = (await task("Codex research"))!;
    const piTask = (await task("Pi research"))!;
    expect(codexTask).toMatchObject({ modelSelection: { instanceId: "codex", model: "gpt-fake-default" }, openedBy: { botId: bot.id, threadId: bot.threadId } });
    expect(piTask).toMatchObject({ modelSelection: { instanceId: "pi", model: "iroha/gpt-6.3-astra" }, openedBy: { botId: bot.id, threadId: bot.threadId } });
    expect(await task("Wrong model")).toBeUndefined();

    const said = async (threadId: string) => (await lines(threadId)).filter((line) => line.role === "bot" && line.kind === "text").map((line) => line.text);
    expect(await said(codexTask.threadId)).toContain("done from fake codex");
    expect(await said(piTask.threadId)).toContain("Hello from pi");

    const delivered = (await lines(bot.threadId)).filter((line) => line.role === "user" && line.text?.startsWith("#")).map((line) => line.text!);
    expect(delivered).toEqual(expect.arrayContaining([
      `#Codex research finished [thread id: ${codexTask.threadId}]:\n\ndone from fake codex`,
      `#Pi research finished [thread id: ${piTask.threadId}]:\n\nHello from pi`,
    ]));
    const resumed = turns().filter((turn) => turn.planKey === "back" && turn.threadId === bot.threadId).map((turn) => JSON.stringify(turn.prompt));
    expect(resumed.some((prompt) => prompt.includes(`#Codex research finished [thread id: ${codexTask.threadId}]`))).toBe(true);
    expect(resumed.some((prompt) => prompt.includes(`#Pi research finished [thread id: ${piTask.threadId}]`))).toBe(true);
    expect(turns().some((turn) => turn.unplanned)).toBe(false);
  }, 180_000);

  it("lets threads open threads down to 3 levels below the chat, across Devices, and refuses the 4th level on the Device that would open it", async () => {
    const back = { key: "back", match: ["finished [thread id:"], repeat: true, reply: "Read a thread's result." };
    writeFileSync(serverA.planPath, JSON.stringify({ [bot.id]: { script: [
      { key: "hop3", match: ["Research Hop 3"], steps: [open("Hop 4 there", { device: "desktop-d" }, true), open("Hop 4 here", {}, true)], reply: "Hop 3 done." }, back,
    ] } }));
    await ask("HOPS: go three levels down", [
      { key: "hops", match: ["HOPS"], steps: [open("Hop 1")], reply: "Started Hop 1." },
      { key: "hop1", match: ["Research Hop 1"], steps: [open("Hop 2")], reply: "Hop 1 done." },
      { key: "hop2", match: ["Research Hop 2"], steps: [open("Hop 3", { device: "server-a" })], reply: "Hop 2 done." }, back,
    ]);
    await expect.poll(() => toolText("hop3", "Hop 4 here", serverA).text, { timeout: 90_000 }).not.toBe("");

    const [hop1, hop2] = [(await task("Hop 1"))!, (await task("Hop 2"))!];
    expect(hop1.openedBy).toMatchObject({ botId: bot.id, threadId: bot.threadId });
    expect(hop2.openedBy).toMatchObject({ botId: bot.id, threadId: hop1.threadId });
    const hops = { hop3: toolText("hop2", "Hop 3"), there: toolText("hop3", "Hop 4 there", serverA), here: toolText("hop3", "Hop 4 here", serverA) };
    expect(hops.hop3).toMatchObject({ error: false, text: expect.stringMatching(/^Started thread #Hop 3 on server-a /) });
    for (const refused of [hops.there, hops.here]) {
      expect(refused.error).toBe(true);
      expect(refused.text).toContain(THREAD_DEPTH_REFUSAL);
    }
    await expect.poll(async () => (await lines(bot.threadId)).some((line) => line.role === "user" && line.text === `#Hop 1 finished [thread id: ${hop1.threadId}]:\n\nRead a thread's result.`), { timeout: 60_000 }).toBe(true);
    await runControlDusk(["wait", "--bot", bot.id, "--task", bot.threadId, "--timeout", "60", "--url", desktopD.url]);
  }, 180_000);

  it("names an unknown Device and an offline one, and says which Devices are online", async () => {
    await ask("ELSEWHERE: try another device", [
      { key: "elsewhere", match: ["ELSEWHERE"], steps: [open("Nowhere", { device: "Laptop Z" }, true)], reply: "No such device." },
    ]);
    await expect.poll(() => toolText("elsewhere", "Nowhere").text, { timeout: 30_000 }).not.toBe("");
    await runControlDusk(["wait", "--bot", bot.id, "--task", bot.threadId, "--timeout", "60", "--url", desktopD.url]);
    expect(toolText("elsewhere", "Nowhere").text).toBe('Couldn\'t start that thread: No device is named "Laptop Z". Online now: desktop-d (this device), server-a.');

    await serverA.stop();
    await expect.poll(async () => ((await (await fetch(`${desktopD.url}/api/devices`)).json()) as DevicesView).devices.find((device) => device.name === "server-a")?.online, { timeout: OFFLINE_WITHIN_MS + 2_000 }).toBe(false);
    await ask("AWAY: try server-a", [
      { key: "away", match: ["AWAY"], steps: [open("While away", { device: "server-a" }, true)], reply: "It is offline." },
    ]);
    await expect.poll(() => toolText("away", "While away").text, { timeout: 30_000 }).not.toBe("");
    expect(toolText("away", "While away").text).toMatch(recentlyOfflineError("Couldn't start that thread: server-a", ". Online now: desktop-d (this device)."));
  }, 120_000);
});
