import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { launchLinkedServers, recentlyOfflineError, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "testing", "fake-claude-cli.ts");
const ONLY_ON_B = "Work Claude only on laptop-b";
const WORK = "claude-work";

let linked: LinkedServers;
let serverA: LinkedServer;
let laptopB: LinkedServer;
let duskBot: { id: string; threadId: string; modelSelection: { instanceId: string } };

type Engine = { id: string; name: string; installed: boolean; enabled: boolean; signedIn: boolean | null; connected: boolean };
type Hosted = { tasks: Array<{ title: string; hostedOn?: string; modelSelection?: { instanceId: string } }> };

async function api(server: LinkedServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const authDir = (instanceId: string) => join(laptopB.dataDir, `auth-${instanceId}`);
const signInOnB = (instanceId: string) => writeFileSync(join(authDir(instanceId), "fake-auth.json"), JSON.stringify({ email: `${instanceId}@example.com` }));
const signOutOnB = async (instanceId: string) => expect((await api(laptopB, "POST", `/api/instances/${instanceId}/auth/sign-out`, {})).status).toBe(200);
const enginesIn = (answer: string): Engine[] => JSON.parse(answer.slice(answer.indexOf("\n") + 1)).engines;
const threadOnB = async (title: string) => ((await api(laptopB, "GET", "/api/bots?messages=0")).body.bots as Hosted[])
  .flatMap((bot) => bot.tasks).find((task) => task.hostedOn === laptopB.id && task.title === title);
const resultBack = async (title: string) => {
  const messages = async () => (await api(serverA, "GET", `/api/threads/${duskBot.threadId}/messages?limit=200`)).body.messages as Array<{ role: string; text?: string }>;
  await expect.poll(async () => (await messages()).some((row) => row.role === "user" && row.text?.startsWith(`#${title} on laptop-b `)), { timeout: 60_000 }).toBe(true);
  await runControlDusk(["wait", "--bot", duskBot.id, "--task", duskBot.threadId, "--timeout", "60", "--url", serverA.url]);
};

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? filesUnder(join(dir, entry.name)) : entry.isFile() ? [join(dir, entry.name)] : []);
}

async function duskBotTurn(key: string, steps: unknown[]): Promise<string[]> {
  writeFileSync(serverA.planPath, JSON.stringify({ [duskBot.id]: { script: [{ key, match: [key], steps, reply: `${key} done.`, timeoutMs: 90_000 }, { key: "result", match: ["[thread id: "], repeat: true, reply: "Noted." }] } }));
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
  linked = await launchLinkedServers(["server-a", "laptop-b"], { scripted: true });
  [serverA, laptopB] = linked.servers as [LinkedServer, LinkedServer];
  const signedInByFile = (displayName: string, instanceId: string) => {
    mkdirSync(authDir(instanceId), { recursive: true });
    signInOnB(instanceId);
    return { driver: "claudeAgent", displayName, config: { cli: FAKE_CLI, configDir: authDir(instanceId) }, environment: { FAKE_CLAUDE_AUTH: "file" } };
  };
  await laptopB.stop();
  writeFileSync(join(laptopB.dataDir, "config.json"), JSON.stringify({ language: "en", instances: { claude: signedInByFile("Claude on laptop-b", "claude"), [WORK]: signedInByFile(ONLY_ON_B, WORK) } }));
  await laptopB.start();
  await vi.waitFor(async () => {
    const views = await Promise.all([serverA, laptopB].map(async (server) => (await api(server, "GET", "/api/devices")).body as DevicesView));
    expect(views.every((view) => view.devices.length === 2 && view.devices.every((device) => device.online))).toBe(true);
  }, { timeout: 30_000, interval: 250 });
  expect((await api(serverA, "PUT", "/api/home", { home: serverA.id })).status).toBe(200);
  duskBot = ((await api(serverA, "GET", "/api/bots?messages=0", undefined, { "x-dusk-own-only": "1" })).body.bots as Array<typeof duskBot & { defaultBot?: unknown }>).find((bot) => bot.defaultBot)!;
  expect(duskBot.modelSelection.instanceId).toBe("claude");
  expect((await api(serverA, "PATCH", `/api/bots/${duskBot.id}`, { approvalMode: "full", applyToAllThreads: true })).status).toBe(200);
}, 180_000);

afterAll(async () => {
  await linked?.close();
}, 60_000);

describe("engines on a Device, asked live", () => {
  it("writes nothing about laptop-b's engines on server-a, which is Home, when server-a asks for them", async () => {
    const asked = await api(serverA, "GET", `/api/engines?onDevice=${laptopB.id}`);
    expect(asked.status).toBe(200);
    expect(asked.body.engines.map((engine: Engine) => engine.name)).toContain(ONLY_ON_B);
    const holding = filesUnder(dirname(serverA.dataDir)).filter((file) => {
      const text = readFileSync(file, "latin1");
      return text.includes(ONLY_ON_B) || text.includes(WORK);
    });
    expect(holding).toEqual([]);
  }, 60_000);

  it("gives dusk bot on server-a laptop-b's own answer, and laptop-b signing an engine out changes the next one", async () => {
    const [onB, here] = await duskBotTurn("T48-READ", [
      { tool: "dusk_action", arguments: { action: "device.engines", input: {}, device: "laptop-b" } },
      { tool: "dusk_action", arguments: { action: "device.engines", input: {} } },
    ]);
    expect(enginesIn(onB!).find((engine) => engine.id === WORK)).toMatchObject({ name: ONLY_ON_B, installed: true, enabled: true, signedIn: true, connected: true });
    expect(enginesIn(here!).map((engine) => engine.name)).not.toContain(ONLY_ON_B);

    await signOutOnB(WORK);
    const [after] = await duskBotTurn("T48-RECHECK", [
      { tool: "dusk_action", arguments: { action: "device.engines", input: {}, device: "laptop-b" } },
    ]);
    expect(enginesIn(after!).find((engine) => engine.id === WORK)).toMatchObject({ installed: true, enabled: true, signedIn: false, connected: false });
  }, 240_000);

  it("starts a thread on laptop-b with an engine it is signed out of, and warns that its first turn may fail", async () => {
    const [started] = await duskBotTurn("T48-SIGNED-OUT", [
      { tool: "start_thread", arguments: { title: "Signed out work", message: "Do signed out work.", device: "laptop-b", model_selection: { instanceId: WORK, model: "claude-opus-5" } } },
    ]);
    expect(started).toMatch(/^Started thread #Signed out work on laptop-b/);
    expect(started).toContain(`${ONLY_ON_B} does not look signed in on laptop-b, so its first turn may fail.`);
    await expect.poll(() => threadOnB("Signed out work"), { timeout: 30_000 }).toBeDefined();
    await resultBack("Signed out work");
  }, 240_000);

  it("with no engine named, runs the thread on the engine laptop-b is signed in to", async () => {
    await signOutOnB("claude");
    signInOnB(WORK);
    await vi.waitFor(async () => {
      const engines = (await api(laptopB, "GET", "/api/engines")).body.engines as Engine[];
      expect(engines.find((engine) => engine.id === WORK)?.connected).toBe(true);
      expect(engines.find((engine) => engine.id === "claude")?.connected).toBe(false);
    }, { timeout: 20_000, interval: 500 });
    const [started] = await duskBotTurn("T48-PICKED", [
      { tool: "start_thread", arguments: { title: "Picked work", message: "Do picked work.", device: "laptop-b" } },
    ]);
    expect(started).toMatch(/^Started thread #Picked work on laptop-b/);
    expect(started).not.toContain("does not look signed in");
    await expect.poll(async () => (await threadOnB("Picked work"))?.modelSelection?.instanceId, { timeout: 30_000 }).toBe(WORK);
    await resultBack("Picked work");
  }, 240_000);

  it("says laptop-b is offline when it is", async () => {
    await laptopB.stop();
    const asked = await api(serverA, "GET", `/api/engines?onDevice=${laptopB.id}`);
    expect(asked).toMatchObject({ status: 503, body: { error: expect.stringMatching(recentlyOfflineError("laptop-b", ".")) } });
    const [offline] = await duskBotTurn("T48-OFFLINE", [
      { tool: "dusk_action", arguments: { action: "device.engines", input: {}, device: "laptop-b" }, expectError: true },
    ]);
    expect(offline).toMatch(recentlyOfflineError("laptop-b", "."));
  }, 240_000);
});
