import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { launchLinkedServers, recentlyOfflineError, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const TESTING = join(dirname(fileURLToPath(import.meta.url)), "testing");
const FAKE_CLAUDE = join(TESTING, "fake-claude-cli.ts");
const FAKE_PI = join(TESTING, "fake-pi-cli.ts");

let linked: LinkedServers;
let serverA: LinkedServer;
let laptopB: LinkedServer;
let duskBot: { id: string; threadId: string };

type Called = { text: string; isError: boolean };
type Hosted = { tasks: Array<{ title: string; hostedOn?: string; modelSelection?: { instanceId: string; model: string } }> };
type Row = { role: string; text?: string; card?: { tool?: string; title: string } };

async function api(server: LinkedServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const pi = (models: string) => ({ driver: "piAgent", displayName: "Pi", environment: { FAKE_PI_MODELS: models }, config: { cli: FAKE_PI, fullAuto: true } });
const hostedOnB = async () => ((await api(laptopB, "GET", "/api/bots?messages=0")).body.bots as Hosted[]).flatMap((bot) => bot.tasks).filter((task) => task.hostedOn === laptopB.id);
const messages = async () => (await api(serverA, "GET", `/api/threads/${duskBot.threadId}/messages?limit=200`)).body.messages as Row[];
const cards = async () => (await messages()).filter((row) => row.card);
const configs = () => [serverA, laptopB].map((server) => readFileSync(join(server.dataDir, "config.json"), "utf8"));

async function duskBotTurn(key: string, steps: unknown[]): Promise<Called[]> {
  writeFileSync(serverA.planPath, JSON.stringify({ [duskBot.id]: { script: [{ key, match: [key], steps, reply: `${key} done.`, timeoutMs: 90_000 }, { key: "result", match: [" finished [thread id: "], repeat: true, reply: "Noted." }] } }));
  const sent = await api(serverA, "POST", `/api/bots/${duskBot.id}/messages`, { text: `${key}: over to you.`, threadId: duskBot.threadId });
  expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
  const evidence = `${serverA.planPath}.evidence.jsonl`;
  const turn = () => existsSync(evidence)
    ? readFileSync(evidence, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)).find((entry) => entry.planKey === key) : undefined;
  await expect.poll(() => turn() !== undefined, { timeout: 90_000 }).toBe(true);
  await runControlDusk(["wait", "--bot", duskBot.id, "--task", duskBot.threadId, "--timeout", "60", "--url", serverA.url]);
  return turn().evidence.filter((entry: any) => entry?.step).map((entry: any) => ({
    text: String(entry.response.result?.content?.[0]?.text ?? entry.response.error?.message ?? ""),
    isError: entry.response.result?.isError === true || entry.response.error !== undefined,
  }));
}

const modelIds = (text: string) => text.split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2).split(" ")[0]!);

beforeAll(async () => {
  linked = await launchLinkedServers(["server-a", "laptop-b"], { scripted: true });
  [serverA, laptopB] = linked.servers as [LinkedServer, LinkedServer];
  await Promise.all([serverA, laptopB].map((server) => server.stop()));
  writeFileSync(join(serverA.dataDir, "config.json"), JSON.stringify({ language: "en", instances: {
    claude: { driver: "claudeAgent", displayName: "Claude", config: { cli: FAKE_CLAUDE }, environment: { FAKE_CLAUDE_ROOM_PLAN: serverA.planPath } },
    "claude-spare": { driver: "claudeAgent", displayName: "Spare Claude", config: { cli: FAKE_CLAUDE }, environment: { FAKE_CLAUDE_AUTH: "out" } },
    pi: pi("lab-a/alpha-one,lab-a/alpha-two"),
  } }));
  writeFileSync(join(laptopB.dataDir, "config.json"), JSON.stringify({ language: "en", instances: {
    claude: { driver: "claudeAgent", displayName: "Claude", config: { cli: FAKE_CLAUDE } },
    pi: pi("lab-b/bravo-one,lab-b/bravo-two"),
  } }));
  await Promise.all([serverA, laptopB].map((server) => server.start()));
  await vi.waitFor(async () => {
    const views = await Promise.all([serverA, laptopB].map(async (server) => (await api(server, "GET", "/api/devices")).body as DevicesView));
    expect(views.every((view) => view.devices.length === 2 && view.devices.every((device) => device.online))).toBe(true);
    for (const server of [serverA, laptopB]) expect((await api(server, "GET", "/api/engines/pi/models")).body.models).toHaveLength(2);
  }, { timeout: 60_000, interval: 500 });
  expect((await api(serverA, "PUT", "/api/home", { home: serverA.id })).status).toBe(200);
  duskBot = ((await api(serverA, "GET", "/api/bots?messages=0", undefined, { "x-dusk-own-only": "1" })).body.bots as Array<typeof duskBot & { defaultBot?: unknown }>).find((bot) => bot.defaultBot)!;
  expect((await api(serverA, "PATCH", `/api/bots/${duskBot.id}`, { approvalMode: "ask", applyToAllThreads: true })).status).toBe(200);
}, 180_000);

afterAll(async () => {
  await linked?.close();
}, 60_000);

describe("bots list engines and models, here or on another Device", () => {
  it("lists every engine on this Device with its id, whether it can run and its default model, at Ask, with no card and nothing changed", async () => {
    const before = configs();
    const shown = (await cards()).length;
    const [engines, models] = await duskBotTurn("T52-HERE", [
      { tool: "list_engines", arguments: {} },
      { tool: "list_models", arguments: { engine: "pi" } },
    ]);
    expect(engines).toEqual({ isError: false, text: expect.stringContaining("Engines on server-a.") });
    expect(engines!.text).toContain("- claude (Claude): can run now");
    expect(engines!.text).toContain("- claude-spare (Spare Claude): can't run now, signed out");
    expect(engines!.text).toContain("- pi (Pi): can run now; default model lab-a/alpha-one");
    expect(models!.isError).toBe(false);
    expect(modelIds(models!.text)).toEqual(["lab-a/alpha-one", "lab-a/alpha-two"]);
    expect(await cards()).toHaveLength(shown);
    expect(configs()).toEqual(before);
  }, 240_000);

  it("reads laptop-b's Pi models from laptop-b, and start_thread there takes one of them as written", async () => {
    expect((await api(serverA, "PATCH", `/api/bots/${duskBot.id}`, { approvalMode: "full", applyToAllThreads: true })).status).toBe(200);
    const [onB] = await duskBotTurn("T52-ON-B", [{ tool: "list_models", arguments: { engine: "pi", device: "laptop-b" } }]);
    expect(onB!.text).toContain("Pi (pi) on laptop-b");
    const ids = modelIds(onB!.text);
    expect(ids).toEqual(["lab-b/bravo-one", "lab-b/bravo-two"]);

    const chosen = { instanceId: "pi", model: ids[1]! };
    const [guessed] = await duskBotTurn("T52-GUESS", [
      { tool: "start_thread", arguments: { title: "Guessed work", message: "Do guessed work.", device: "laptop-b", model_selection: { instanceId: "pi", model: "bravo-three" } }, expectError: true },
    ]);
    const [started] = await duskBotTurn("T52-START", [
      { tool: "start_thread", arguments: { title: "Bravo work", message: "Do bravo work.", device: "laptop-b", model_selection: chosen } },
    ]);
    expect(guessed).toEqual({ isError: true, text: expect.stringContaining('is not offered by instance "pi"') });
    expect(guessed!.text).toContain("See list_models for every id it offers.");
    expect(started!.text).toMatch(/^Started thread #Bravo work on laptop-b/);
    await expect.poll(async () => (await hostedOnB()).find((task) => task.title === "Bravo work")?.modelSelection, { timeout: 30_000 }).toMatchObject(chosen);
    await expect.poll(async () => (await messages()).some((row) => row.role === "user" && row.text?.includes("#Bravo work on laptop-b finished")), { timeout: 60_000 }).toBe(true);
    await runControlDusk(["wait", "--bot", duskBot.id, "--task", duskBot.threadId, "--timeout", "60", "--url", serverA.url]);
  }, 240_000);

  it("names an unknown Device and an offline one, with the Devices that are online", async () => {
    const [unknown] = await duskBotTurn("T52-UNKNOWN", [{ tool: "list_engines", arguments: { device: "laptop-z" }, expectError: true }]);
    expect(unknown).toEqual({ isError: true, text: 'No device is named "laptop-z". Online now: server-a (this device), laptop-b.' });

    await laptopB.stop();
    const [offline] = await duskBotTurn("T52-OFFLINE", [{ tool: "list_models", arguments: { engine: "pi", device: "laptop-b" }, expectError: true }]);
    expect(offline).toEqual({ isError: true, text: expect.stringMatching(recentlyOfflineError("laptop-b", ". Online now: server-a (this device).")) });
  }, 240_000);
});
