import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { OWN_ONLY_HEADER } from "./device-bots/serve.ts";
import { OFFLINE_WITHIN_MS } from "./device-link/link.ts";
import { launchLinkedServers, recentlyOfflineError, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";
import { openSse } from "./testing/sse.ts";

const turns = mkdtempSync(join(tmpdir(), "dusk-device-move-"));
const TOOL_CALLS_END_ONCE_THIS_EXISTS = join(turns, "release");
const ENGINE = { FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{ name: "Bash", input: { command: "echo working" }, hold: true }]), FAKE_CLAUDE_RELEASE: TOOL_CALLS_END_ONCE_THIS_EXISTS };

let linked: LinkedServers;
let laptopC: LinkedServer;
let desktopF: LinkedServer;
let watcher: LinkedServer;

const OWN_ONLY = { [OWN_ONLY_HEADER]: "1" };
const CAPABILITY_KEY = "device-move-fixture-capability";

async function api(server: LinkedServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function until<T>(ms: number, read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const botsOn = async (server: LinkedServer, id: string, headers?: Record<string, string>) => ((await api(server, "GET", "/api/bots", undefined, headers)).body.bots as any[]).filter((bot) => bot.id === id);
const botOn = async (server: LinkedServer, id: string, headers?: Record<string, string>) => (await botsOn(server, id, headers))[0];
const lines = async (server: LinkedServer, threadId: string) => ((await api(server, "GET", `/api/threads/${threadId}/messages`)).body?.messages ?? []) as any[];
const routinesOn = async (server: LinkedServer) => (await api(server, "GET", "/api/routines")).body as { routines: any[]; runs: any[] };
const move = async (botId: string) => (await api(laptopC, "GET", `/api/device-moves/${botId}`)).body.move;
const memory = async (server: LinkedServer, botId: string, path: string) => (await api(server, "GET", `/api/bots/${botId}/memory/file?path=${encodeURIComponent(path)}`)).body?.text as string | undefined;

async function busyBot(name: string, fileBytes: number, routineAt: number) {
  const bot = (await api(laptopC, "POST", "/api/bots", { name })).body.bot as { id: string; threadId: string };
  expect((await api(laptopC, "PATCH", `/api/bots/${bot.id}`, { section: "Research", pinned: true })).status).toBe(200);
  expect((await api(laptopC, "POST", `/api/bots/${bot.id}/messages`, { text: `${name}-plan-marker` })).status).toBe(202);
  await until(30_000, () => botOn(laptopC, bot.id), (held) => !held.busy && held.lastMessage !== undefined);
  expect((await api(laptopC, "PUT", `/api/bots/${bot.id}/memory/file`, { path: "MEMORY.md", text: "- 2026-12-16: The owner drinks green tea.\n" })).status).toBe(200);
  expect((await api(laptopC, "PUT", `/api/bots/${bot.id}/memory/file`, { path: "memory/projects.md", text: "- 2026-12-16: The garden plan is due in March.\n" })).status).toBe(200);
  const folder = join(laptopC.dataDir, "workspaces", bot.id, "notes");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "plan.txt"), "dig, plant, water\n");
  writeFileSync(join(folder, "photos.bin"), randomBytes(fileBytes));
  const routine = (await api(laptopC, "POST", "/api/routines", { name: `${name} reminder`, prompt: "Say good morning.", botId: bot.id, schedule: { type: "once", at: routineAt } })).body.routine;
  return { ...bot, routine, said: await lines(laptopC, bot.threadId) };
}

beforeAll(async () => {
  writeFileSync(TOOL_CALLS_END_ONCE_THIS_EXISTS, "");
  Object.assign(process.env, ENGINE);
  linked = await launchLinkedServers(["laptop-c", "desktop-f", "desktop-e"], { env: { DUSK_TEST_INTERNAL_CAPABILITY_KEY: CAPABILITY_KEY } });
  [laptopC, desktopF, watcher] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
}, 120_000);

afterAll(async () => {
  await linked?.close();
  for (const key of Object.keys(ENGINE)) delete process.env[key];
  rmSync(turns, { recursive: true, force: true });
}, 60_000);

describe("moving a bot to another device", () => {
  it("carries its chats, memory notes, files, place and routine, leaves nothing active behind, and its routine fires there", async () => {
    const at = Date.now() + 75_000;
    const bot = await busyBot("Scout", 1_500_000, at);
    expect(bot.said.length).toBeGreaterThanOrEqual(2);

    expect((await api(laptopC, "POST", `/api/device-moves/${bot.id}`, { deviceId: desktopF.id })).status).toBe(202);
    const done = await until(60_000, () => move(bot.id), (view) => view?.state !== "moving");
    expect(done).toEqual({ state: "moved", device: { id: desktopF.id, name: "desktop-f" } });

    const there = await botOn(desktopF, bot.id);
    expect(there).toMatchObject({ name: "Scout", section: "Research", pinned: true, threadId: bot.threadId });
    expect(there.movedTo).toBeUndefined();
    expect((await lines(desktopF, bot.threadId)).map((line) => line.text)).toEqual(bot.said.map((line) => line.text));
    expect(await memory(desktopF, bot.id, "MEMORY.md")).toContain("green tea");
    expect(await memory(desktopF, bot.id, "memory/projects.md")).toContain("garden plan");
    for (const name of ["plan.txt", "photos.bin"]) {
      expect(readFileSync(join(desktopF.dataDir, "workspaces", bot.id, "notes", name)).equals(readFileSync(join(laptopC.dataDir, "workspaces", bot.id, "notes", name)))).toBe(true);
    }
    expect((await routinesOn(desktopF)).routines.find((routine) => routine.id === bot.routine.id)).toMatchObject({ enabled: true, nextRunAt: at, botId: bot.id });

    const left = await botOn(laptopC, bot.id, OWN_ONLY);
    expect(left).toMatchObject({ hidden: true, movedTo: { state: "moved", team: { id: desktopF.id } } });
    expect((await routinesOn(laptopC)).routines.some((routine) => routine.botId === bot.id)).toBe(false);
    expect((await api(laptopC, "POST", `/api/bots/${bot.id}/messages`, { text: "are you still here?" }, OWN_ONLY)).status).toBe(409);
    const listed = await until(10_000, () => botsOn(laptopC, bot.id), (shown) => shown.length === 1 && shown[0].movedTo === undefined);
    expect(listed).toMatchObject([{ name: "Scout", deviceOffline: false }]);
    expect(listed[0].movedTo).toBeUndefined();
    expect((await api(laptopC, "POST", `/api/bots/${bot.id}/messages`, { text: "asked from Laptop C" })).status).toBe(202);
    expect((await until(30_000, () => lines(desktopF, bot.threadId), (said) => said.some((line) => line.text === "asked from Laptop C"))).map((line) => line.text)).toContain("asked from Laptop C");

    const ran = await until(at - Date.now() + 45_000, () => routinesOn(desktopF), (state) => state.runs.some((run) => run.routineId === bot.routine.id && run.status === "completed"));
    expect(ran.runs.filter((run) => run.routineId === bot.routine.id).map((run) => run.status)).toContain("completed");
    expect((await routinesOn(laptopC)).runs.some((run) => run.routineId === bot.routine.id)).toBe(false);
  }, 240_000);

  it("keeps the bot shown on a third device, which never hears it was moved away or hidden", async () => {
    const bot = (await api(laptopC, "POST", "/api/bots", { name: "Scout" })).body.bot as { id: string };
    await until(10_000, () => botsOn(watcher, bot.id), (shown) => shown.length === 1);
    const live = await openSse(`${watcher.url}/api/events`);
    try {
      expect((await api(laptopC, "POST", `/api/device-moves/${bot.id}`, { deviceId: desktopF.id })).status).toBe(202);
      expect(await until(60_000, () => move(bot.id), (view) => view?.state !== "moving")).toEqual({ state: "moved", device: { id: desktopF.id, name: "desktop-f" } });
      const later = (await api(laptopC, "POST", "/api/bots", { name: "Later" })).body.bot as { id: string };
      await live.until((frame) => frame.kind === "bot" && frame.bot?.id === later.id && !frame.bot.fromIndex, 20_000);
      expect(live.frames.filter((frame) => frame.kind === "bot" && frame.bot?.id === bot.id && (frame.bot.hidden || frame.bot.movedTo?.state === "moved"))).toEqual([]);
    } finally {
      live.close();
    }
  }, 120_000);

  it("shows the bot in the app of the device it left as the other device lists it, never as archived or moved away", async () => {
    const bot = (await api(laptopC, "POST", "/api/bots", { name: "Robin" })).body.bot as { id: string };
    expect((await api(laptopC, "POST", `/api/device-moves/${bot.id}`, { deviceId: desktopF.id })).status).toBe(202);
    expect(await until(60_000, () => move(bot.id), (view) => view?.state !== "moving")).toEqual({ state: "moved", device: { id: desktopF.id, name: "desktop-f" } });
    await until(10_000, () => botsOn(laptopC, bot.id), (shown) => shown.length === 1 && shown[0].movedTo === undefined);
    const live = await openSse(`${laptopC.url}/api/events`);
    try {
      expect((await api(laptopC, "PATCH", `/api/bots/${bot.id}`, { color: "teal" }, OWN_ONLY)).status).toBe(200);
      const later = (await api(laptopC, "POST", "/api/bots", { name: "Later" })).body.bot as { id: string };
      await live.until((frame) => frame.kind === "bot" && frame.bot?.id === later.id && !frame.bot.fromIndex, 20_000);
      const frames = live.frames.filter((frame) => frame.kind === "bot" && frame.bot?.id === bot.id);
      expect(frames.length, "the change on the device it left still reaches its app").toBeGreaterThan(0);
      expect(frames.filter((frame) => frame.bot.hidden || frame.bot.movedTo || !frame.bot.fromIndex)).toEqual([]);
    } finally {
      live.close();
    }
  }, 120_000);

  it("lists the bot to a bot on the device it left as on the device it went to, and hands it work there", async () => {
    const lead = (await api(laptopC, "POST", "/api/bots", { name: "Lead" })).body.bot as { id: string; threadId: string };
    const bot = (await api(laptopC, "POST", "/api/bots", { name: "Heron" })).body.bot as { id: string };
    expect((await api(laptopC, "POST", `/api/device-moves/${bot.id}`, { deviceId: desktopF.id })).status).toBe(202);
    expect(await until(60_000, () => move(bot.id), (view) => view?.state !== "moving")).toEqual({ state: "moved", device: { id: desktopF.id, name: "desktop-f" } });
    await until(10_000, () => botsOn(laptopC, bot.id), (shown) => shown.length === 1 && shown[0].movedTo === undefined);
    const minted = await api(laptopC, "POST", "/api/testing/internal-capability", { botId: lead.id, threadId: lead.threadId, kind: "agents" }, { "x-dusk-test-capability": CAPABILITY_KEY });
    expect(minted.status).toBe(201);
    const asLead = { authorization: `Bearer ${minted.body.token}` };

    const listed = await api(laptopC, "GET", `/api/internal/agents?self=${lead.id}`, undefined, asLead);
    expect((listed.body.bots as any[]).filter((one) => one.id === bot.id)).toEqual([expect.objectContaining({ name: "Heron", device: "desktop-f", online: true })]);

    const handed = await api(laptopC, "POST", "/api/internal/coordinate-bots", { botIds: [bot.id], message: "Count the shelves 3b8e." }, asLead);
    expect(handed.status, JSON.stringify(handed.body)).toBe(200);
    expect(handed.body.receipts).toEqual([expect.objectContaining({ botId: bot.id, outcome: "started", detail: expect.stringContaining("on desktopF; Heron starts it there now") })]);
  }, 120_000);

  it("leaves the bot working where it was, with everything it had, when the other device stops mid-move", async () => {
    const bot = await busyBot("Wren", 1_500_000, Date.now() + 3_600_000);
    rmSync(TOOL_CALLS_END_ONCE_THIS_EXISTS);
    expect((await api(laptopC, "POST", `/api/bots/${bot.id}/messages`, { text: "keep working on the plan" })).status).toBe(202);
    await until(30_000, () => botOn(laptopC, bot.id), (held) => held.busy === true);
    expect((await api(laptopC, "POST", `/api/device-moves/${bot.id}`, { deviceId: desktopF.id })).status).toBe(202);
    const copyWhileWorkingEndsWithTheRoutine = () => until(30_000, () => routinesOn(desktopF), (state) => state.routines.some((routine) => routine.id === bot.routine.id));
    await copyWhileWorkingEndsWithTheRoutine();
    await desktopF.stop();
    writeFileSync(TOOL_CALLS_END_ONCE_THIS_EXISTS, "");

    const stopped = await until(60_000, () => move(bot.id), (view) => view?.state !== "moving");
    expect(stopped).toMatchObject({ state: "failed", device: { id: desktopF.id } });
    const here = await botOn(laptopC, bot.id);
    expect(here.movedTo).toBeUndefined();
    expect(here).toMatchObject({ name: "Wren", section: "Research", pinned: true });
    expect((await lines(laptopC, bot.threadId)).slice(0, bot.said.length).map((line) => line.text)).toEqual(bot.said.map((line) => line.text));
    expect(await memory(laptopC, bot.id, "MEMORY.md")).toContain("green tea");
    expect(readFileSync(join(laptopC.dataDir, "workspaces", bot.id, "notes", "plan.txt"), "utf8")).toBe("dig, plant, water\n");
    expect((await routinesOn(laptopC)).routines.find((routine) => routine.id === bot.routine.id)).toMatchObject({ enabled: true, nextRunAt: bot.routine.nextRunAt });
    await until(30_000, () => botOn(laptopC, bot.id), (held) => !held.busy);
    const before = (await lines(laptopC, bot.threadId)).length;
    expect((await api(laptopC, "POST", `/api/bots/${bot.id}/messages`, { text: "still with me?" })).status).toBe(202);
    await until(30_000, () => lines(laptopC, bot.threadId), (said) => said.length >= before + 2);

    await desktopF.start();
    const back = await until(OFFLINE_WITHIN_MS * 3, () => api(laptopC, "GET", "/api/devices"), (view) => (view.body as DevicesView).devices.some((device) => device.id === desktopF.id && device.online));
    expect((back.body as DevicesView).devices.find((device) => device.id === desktopF.id)?.online).toBe(true);
    expect(await botOn(desktopF, bot.id, OWN_ONLY)).toBeUndefined();
  }, 240_000);

  it("refuses to move a bot to a device that is offline", async () => {
    const bot = (await api(laptopC, "POST", "/api/bots", { name: "Finch" })).body.bot as { id: string };
    await desktopF.stop();
    await until(OFFLINE_WITHIN_MS * 2, () => api(laptopC, "GET", "/api/devices"), (view) => (view.body as DevicesView).devices.some((device) => device.id === desktopF.id && !device.online));
    const refused = await api(laptopC, "POST", `/api/device-moves/${bot.id}`, { deviceId: desktopF.id });
    expect(refused).toEqual({ status: 409, body: { error: expect.stringMatching(recentlyOfflineError("desktop-f", ". A bot moves only to a device dusk can reach.")) } });
    expect((await botOn(laptopC, bot.id)).movedTo).toBeUndefined();
    expect(await move(bot.id)).toBeNull();
    await desktopF.start();
  }, 120_000);
});
