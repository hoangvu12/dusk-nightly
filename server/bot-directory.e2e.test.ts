import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { runControlDusk } from "../scripts/control-dusk.ts";
import { launchLinkedServers, recentlyOfflineError, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const POLL = { timeout: 60_000, interval: 250 };
const FAKE_CLAUDE = join(dirname(fileURLToPath(import.meta.url)), "testing", "fake-claude-cli.ts");

type Bot = { id: string; threadId: string; name: string };
type Turn = { planKey?: string; evidence: Array<{ step?: unknown; response?: { result?: { content: Array<{ text: string }>; isError?: boolean } } }> };
type Entry = { key: string; match: string[]; repeat?: boolean; steps?: unknown[]; reply?: string };

let linked: LinkedServers;
let homeC: LinkedServer;
let deviceA: LinkedServer;
let deviceB: LinkedServer;
let lead: Bot;
let heron: Bot;
let courier: Bot;
let bravoModel: string;
const plan: Record<string, { script: Entry[] }> = {};

async function api(server: LinkedServer, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
const newBot = async (server: LinkedServer, name: string): Promise<Bot> => (await api(server, "POST", "/api/bots", { name })).body.bot;
const turns = (): Turn[] => existsSync(`${deviceA.planPath}.evidence.jsonl`)
  ? readFileSync(`${deviceA.planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Turn) : [];

async function leadSays(key: string, steps: unknown[]): Promise<Array<{ text: string; error: boolean }>> {
  (plan[lead.id] ??= { script: [{ key: "anything-else", match: [], repeat: true, reply: "Nothing to add." }] }).script.unshift({ key, match: [key], steps, reply: `${key} done.` });
  writeFileSync(deviceA.planPath, JSON.stringify(plan));
  expect((await api(deviceA, "POST", `/api/bots/${lead.id}/messages`, { text: key })).status).toBeLessThan(300);
  await vi.waitFor(() => { if (!turns().some((one) => one.planKey === key)) throw new Error(`Lead has not taken the ${key} turn`); }, POLL);
  await runControlDusk(["wait", "--bot", lead.id, "--task", lead.threadId, "--timeout", "60", "--url", deviceA.url]);
  return turns().find((one) => one.planKey === key)!.evidence.flatMap((entry) => entry.step && entry.response?.result
    ? [{ text: entry.response.result.content.map((part) => part.text).join("\n"), error: entry.response.result.isError === true }] : []);
}

beforeAll(async () => {
  linked = await launchLinkedServers(["home-c", "device-a", "device-b"], { scripted: true });
  [homeC, deviceA, deviceB] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
  expect((await api(homeC, "PUT", "/api/home", { home: homeC.id })).status).toBe(200);
  const config = JSON.parse(readFileSync(join(deviceB.dataDir, "config.json"), "utf8"));
  config.instances.bravo = { driver: "claudeAgent", displayName: "Bravo Claude", config: { cli: FAKE_CLAUDE } };
  await deviceB.stop();
  writeFileSync(join(deviceB.dataDir, "config.json"), JSON.stringify(config));
  await deviceB.start();
  const bravo = ((await api(deviceB, "GET", "/api/instances")).body.instances as Array<{ instanceId: string; models: { default?: string; options: Array<{ id: string }> } }>).find((one) => one.instanceId === "bravo")!;
  bravoModel = bravo.models.options[0]?.id ?? bravo.models.default!;

  lead = await newBot(deviceA, "Lead");
  heron = await newBot(deviceA, "Heron");
  courier = await newBot(deviceB, "Courier");
  expect((await api(deviceA, "POST", `/api/device-moves/${heron.id}`, { deviceId: deviceB.id })).status).toBe(202);
  await vi.waitFor(async () => { if ((await api(deviceA, "GET", `/api/device-moves/${heron.id}`)).body.move?.state !== "moved") throw new Error("Heron has not moved yet"); }, POLL);
  expect((await api(deviceB, "PATCH", `/api/bots/${heron.id}`, { modelSelection: { instanceId: "bravo", model: bravoModel } })).status).toBe(200);
  await vi.waitFor(async () => {
    const shown = (await api(deviceA, "GET", "/api/bots?messages=0")).body.bots as Array<{ id: string; deviceOffline?: boolean }>;
    for (const id of [heron.id, courier.id]) if (shown.find((one) => one.id === id)?.deviceOffline !== false) throw new Error("device-a does not list device-b's bots from the Index yet");
  }, POLL);
}, 240_000);

afterAll(async () => {
  await linked?.close();
}, 60_000);

describe("list_bots and get_bot read each bot from the Device it runs on", () => {
  it("lists a bot moved away as on the Device it went to, and get_bot reads its model and engines there, not the copy the move left behind", async () => {
    const [listed, read] = await leadSays("Who is on the team 2a6c", [{ tool: "list_bots", arguments: {} }, { tool: "get_bot", arguments: { bot: heron.id } }]);
    expect(read).toMatchObject({ error: false, text: expect.stringContaining(`@Heron (id ${heron.id}) on device-b: idle`) });
    expect(read!.text).toContain(`modelSelection: {"instanceId":"bravo","model":"${bravoModel}"`);
    expect(read!.text).toContain("Engines on device-b for modelSelection");
    expect(read!.text).toContain("- Bravo Claude (instanceId bravo,");
    expect(listed!.text).toMatch(new RegExp(`^- Heron \\[id: ${heron.id}\\] · device-b · idle`, "m"));
    expect(listed!.text).toMatch(new RegExp(`^- Courier \\[id: ${courier.id}\\] · device-b · idle`, "m"));
    expect(listed!.text).not.toContain("incomplete:");
  }, 120_000);

  it("sets up and pauses an automation of a bot on another Device on that Device, and each receipt reads it back from there", async () => {
    const [created] = await leadSays("Courier's parcel check 7d1e", [{ tool: "trigger", arguments: {
      action: "create", when: "schedule", for_bot_id: courier.id, name: "Parcel check", instructions: "Check the parcel queue.", schedule: { type: "daily", time: "09:00" },
    } }]);
    expect(created).toMatchObject({ error: false, text: expect.stringContaining(`on device-b. It applied at once; the person sees it in Courier's chat "@Lead · work"`) });
    expect(created!.text).toMatch(/Read back at \S+: "Parcel check" is stored, on; next run \d{4}-\d\d-\d\dT/);
    const id = created!.text.match(/trigger id ([\w-]+)/)![1]!;
    const routinesOn = async (server: LinkedServer) => (await api(server, "GET", "/api/routines")).body.routines as Array<{ id: string; botId: string; enabled: boolean }>;
    expect((await routinesOn(deviceB)).find((one) => one.id === id)).toMatchObject({ botId: courier.id, enabled: true });
    expect((await routinesOn(deviceA)).some((one) => one.id === id)).toBe(false);

    const [paused, listed] = await leadSays("Pause Courier's parcel check 4e2a", [
      { tool: "trigger", arguments: { action: "pause", trigger_id: id, for_bot_id: courier.id } },
      { tool: "trigger_info", arguments: { action: "list", for_bot_id: courier.id } },
    ]);
    expect(paused!.text).toMatch(/Read back at \S+: "Parcel check" is stored, paused; next run none\./);
    expect((await routinesOn(deviceB)).find((one) => one.id === id)?.enabled).toBe(false);
    expect(listed).toMatchObject({ error: false, text: expect.stringContaining(`"id": "${id}"`) });
    expect(listed!.text).toContain('"enabled": false');
  }, 120_000);

  it("lists every bot's automations on every Device, and names a Device that is offline with when it was last seen", async () => {
    const [online] = await leadSays("Everyone's automations 3c9b", [{ tool: "trigger_info", arguments: { action: "list", for_bot_id: "all" } }]);
    expect(online!.text).toContain('"bot": "Courier"');
    expect(online!.text).toContain('"name": "Parcel check"');
    expect(online!.text).not.toContain("unreachable");
    await deviceB.stop();
    try {
      const [offline] = await leadSays("Everyone's automations now 8f2d", [{ tool: "trigger_info", arguments: { action: "list", for_bot_id: "all" } }]);
      expect(offline!.text).toContain('"bot": "Lead"');
      expect(offline!.text).not.toContain('"bot": "Courier"');
      expect(offline!.text).toContain("unreachable, so its bots' automations are not listed:");
      expect(offline!.text).toMatch(recentlyOfflineError("device-b", "."));
    } finally {
      await deviceB.start();
    }
  }, 180_000);

  it("with Home stopped, lists the bots of the Devices that answer, live, says the list is incomplete, and says why work can't be sent", async () => {
    await homeC.stop();
    await vi.waitFor(async () => { if ((await api(deviceA, "GET", "/api/bots?messages=0")).body.sharedList !== "home-unreachable") throw new Error("device-a has not noticed Home is gone"); }, POLL);
    const [listed, handed] = await leadSays("Who is on the team now 5b3f", [
      { tool: "list_bots", arguments: {} },
      { arguments: { bot_ids: [courier.id], message: "Carry the parcel 1c4d." }, expectError: true },
    ]);
    expect(listed!.text).toMatch(new RegExp(`^- Courier \\[id: ${courier.id}\\] · device-b · idle`, "m"));
    expect(listed!.text).toMatch(new RegExp(`^- Heron \\[id: ${heron.id}\\] · device-b · idle`, "m"));
    expect(listed!.text.split("\n").at(-1)).toBe("incomplete: Home unreachable, bots on offline Devices not shown");
    expect(handed!.text).toContain("Courier runs on device-b, but Home can't be reached, so nothing was sent.");
  }, 180_000);
});
