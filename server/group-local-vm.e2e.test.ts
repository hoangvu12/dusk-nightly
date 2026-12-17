import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { writeFileAtomic } from "./atomic.ts";
import { freePortBlock } from "./testing/ports.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { engineFreePath } from "./testing/engine-free-path.ts";
import { appHandsItOver } from "./testing/your-computer.ts";
import { THIS_COMPUTER_NOT_READY } from "../shared/your-computer.ts";
import { agentsEnv } from "./testing/mounted-mcp.ts";
import { askMountedComputer } from "./testing/mounted-computer.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CALL_WAIT_MS = 3_000;
const VPS_MODEL = { instanceId: "vpsFixture", model: "claude-sonnet-5" };
let child: ChildProcess;
let fixtureHome = "";
let base = "";
let stateFile = "";
let dumpFile = "";
let finishFile = "";
let cuaDescriptor = "";
let stderr = "";
let vpsStateFile = "";
let driverLog = "";
const readVpsState = (): { containers?: Record<string, string>; actions?: Array<{ action: string; ownerId: string }> } => JSON.parse(readFileSync(vpsStateFile, "utf8"));
const vpsState = (state: ReturnType<typeof readVpsState> = {}) => writeFileAtomic(vpsStateFile, JSON.stringify(state));
const vmState = (state: Record<string, unknown> = {}) => writeFileAtomic(stateFile, JSON.stringify(state));
const api = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await r.json() as any;
  expect(r.ok, `${method} ${path}: ${JSON.stringify(result)}`).toBe(true);
  return result;
};
async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean): Promise<T> {
  const end = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() >= end) throw new Error(`Fixture wait expired: ${JSON.stringify(value)}\n${stderr}`);
    await new Promise(r => setTimeout(r, 40));
  }
}
// A poll can land mid-write (macOS CI read truncated JSON): a parse error means "not yet".
const dump = () => until(() => {
  if (!existsSync(dumpFile)) return null;
  try { return JSON.parse(readFileSync(dumpFile, "utf8")); } catch { return null; }
}, Boolean);
// The seeded Chief answers a failed run with a Problems to look at turn on this same engine, and that turn writes the dump.
async function stepDownSeededChief() {
  const seeded = (await api("GET", "/api/bots?messages=0")).bots.find((bot: any) => bot.chiefOfStaff);
  if (seeded) await api("PATCH", `/api/bots/${seeded.id}`, { chiefOfStaff: false });
}
const idle = (botId: string) => until(() => api("GET", "/api/bots?messages=0"), s => !s.bots.find((b: any) => b.id === botId)?.busy);
const computer = (d: any) => d.mcpConfig.mcpServers.computer;
const gate = (c: any) => fetch(c.env.DUSK_CONTROL_URL, { headers: { authorization: `Bearer ${c.env.DUSK_CONTROL_TOKEN}` } });
const relayAnswers = (c: any) => askMountedComputer(c, "tools/list").then(answer => Array.isArray(answer.result?.tools), () => false);
const driverCallsFor = (ownerId: string) => until(() => existsSync(driverLog)
  ? readFileSync(driverLog, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(entry => entry.ownerId === ownerId)
  : [], calls => calls.length > 0);

beforeAll(async () => {
  fixtureHome = mkdtempSync(join(tmpdir(), "dusk-group-vm-"));
  stateFile = join(fixtureHome, "vm.json");
  dumpFile = join(fixtureHome, "dump.json");
  finishFile = join(fixtureHome, "finish");
  cuaDescriptor = join(fixtureHome, "user-data", "cua-connection.json");
  vmState();
  vpsStateFile = join(fixtureHome, "vps.json");
  driverLog = join(fixtureHome, "driver.log");
  vpsState();
  const data = join(fixtureHome, "data");
  const ui = join(fixtureHome, "static");
  mkdirSync(data, { recursive: true }); mkdirSync(join(ui, "assets"), { recursive: true });
  writeFileSync(join(ui, "index.html"), "<title>Isolated VM routing</title>");
  writeFileSync(join(ui, "assets", "test.css"), "body{}");
  const engine = {
    driver: "claudeAgent", config: { cli: join(ROOT, "server/testing/fake-claude-cli.ts") },
    environment: { FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_DUMP: dumpFile, FAKE_CLAUDE_SLOW_FINISH_GATE: finishFile },
  };
  writeFileSync(join(data, "config.json"), JSON.stringify({ features: { llmThreadTitles: false }, instances: {
    claude: engine,
    vpsFixture: { ...engine, environment: { ...engine.environment, FAKE_CLAUDE_USES_CLOUD_COMPUTER: "1" } },
  } }));
  const port = await freePortBlock([0, 1]);
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["--import", pathToFileURL(join(ROOT, "server/testing/group-local-vm-hooks.mjs")).href,
    "--import", pathToFileURL(join(ROOT, "server/testing/desktop-parent.mjs")).href, join(ROOT, "server/index.ts")], {
    cwd: ROOT, env: {
      PATH: engineFreePath(fixtureHome), DUSK_TEST_SEALED_PATH: "1", ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      HOME: fixtureHome, USERPROFILE: fixtureHome, DUSK_DATA_DIR: data,
      APPDATA: join(fixtureHome, "appdata"), LOCALAPPDATA: join(fixtureHome, "localappdata"),
      TEMP: fixtureHome, TMP: fixtureHome, TMPDIR: fixtureHome,
      DUSK_PORT: String(port), DUSK_WEBHOOK_PORT: String(port + 1), DUSK_STATIC_DIR: ui, DUSK_TEST_VM_STATE: stateFile,
      DUSK_TEST_VPS_STATE: vpsStateFile, DUSK_TEST_VPS_DRIVER_LOG: driverLog,
      DUSK_COMPUTER_CALL_WAIT_MS: String(CALL_WAIT_MS),
      DUSK_USER_DATA: join(fixtureHome, "user-data"), DUSK_TEST_DESKTOP_CUA_CONNECTION: cuaDescriptor,
    }, stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout!.on("data", () => {});
  child.stderr!.on("data", c => { stderr += c; });
  await until(async () => {
    if (child.exitCode !== null) throw new Error(stderr);
    try { return (await fetch(base + "/api/health")).ok; } catch { return false; }
  }, Boolean);
  await stepDownSeededChief();
});
afterAll(async () => {
  if (stateFile) vmState();
  if (finishFile) writeFileSync(finishFile, "finish");
  await waitForExit(child, { signal: "SIGTERM" });
  if (fixtureHome) await removeTempDir(fixtureHome);
});
const rooms = new Map<string, string[]>();
async function cleanupRooms() {
  const pending = [...rooms];
  rooms.clear();
  const errors: unknown[] = [];
  const attempt = async (operation: () => unknown | Promise<unknown>) => {
    try { await operation(); } catch (error) { errors.push(error); }
  };
  // Stop before releasing shared gates, or a cancelled setup dispatches as the next test reuses the files.
  for (const [id] of pending) await attempt(() => stop(id));
  await attempt(() => vmState());
  await attempt(() => writeFileSync(finishFile, "finish"));
  for (const [id, members] of pending) {
    for (const botId of members) await attempt(() => idle(botId));
    await attempt(() => api("DELETE", `/api/groups/${id}`));
    for (const botId of members) await attempt(() => api("DELETE", `/api/bots/${botId}`));
  }
  if (errors.length) throw new AggregateError(errors, "Fixture room cleanup failed");
}
afterEach(cleanupRooms);
async function room() {
  vmState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
  const bots = [];
  for (const name of ["VM lead", "VM worker"]) {
    const { bot } = await api("POST", "/api/bots", { name });
    bots.push(bot);
  }
  const { group } = await api("POST", "/api/groups", { name: "Fixture VM room", memberIds: bots.map(b => b.id),
    setup: { bulletin: "", defaultResponder: { kind: "member", botId: bots[0].id } } });
  rooms.set(group.id, bots.map(bot => bot.id));
  return { bots, group };
}
const send = (id: string) => api("POST", `/api/groups/${id}/messages`, { text: "Reply once." });
const stop = (id: string) => api("POST", `/api/groups/${id}/interrupt`, {});

describe("Group Local VM ownership on the real isolated server", () => {
  it("does not stall an admitted turn waiting for another turn's shared VPS computer", async () => {
    const section = `Watchdog fixture ${randomUUID()}`;
    const bots: any[] = [];
    try {
      vmState(); vpsState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
      // one desktop for the whole team, as the isolated fixture has no per-bot screens to give out
      await api("PUT", "/api/config", { vps: { sshAlias: "fixture-vps", independentScreens: false } });
      for (const name of ["Computer holder", "Computer waiter"]) {
        const { bot } = await api("POST", "/api/bots", { name, section, modelSelection: VPS_MODEL });
        bots.push(bot);
      }
      const requestId = randomUUID();
      await api("POST", "/api/team-computers", { requestId, name: "Wait watchdog fixture", acknowledgeCost: true });
      await api("PATCH", `/api/team-computers/${requestId}`, { section, acknowledgeSharedAccess: true });
      await api("POST", `/api/bots/${bots[0].id}/messages`, { text: "Hold the shared computer" });
      const holder = computer(await dump());
      expect((await gate(holder)).status).toBe(200);
      await api("POST", `/api/bots/${bots[1].id}/messages`, { text: "Wait for the shared computer" });
      const transcript = () => api("GET", `/api/threads/${bots[1].threadId}/messages?limit=50`);
      await until(transcript, value => JSON.stringify(value).includes("Waiting for"));
      vmState({ stallThread: bots[1].threadId });
      await new Promise(resolve => setTimeout(resolve, 400));
      expect(JSON.stringify(await transcript())).not.toContain("the turn was stopped");
      const state = await api("GET", "/api/bots?messages=0");
      expect(state.bots.find((bot: any) => bot.id === bots[1].id).busy).toBe(true);
      vmState();
      writeFileSync(finishFile, "finish");
      await idle(bots[0].id); await idle(bots[1].id);
      expect(readVpsState().actions).toEqual([{ action: "create", ownerId: `computer_${requestId}` }]);
      const settled = await transcript();
      expect(JSON.stringify(settled)).not.toContain("the turn was stopped");
      expect(JSON.stringify(settled)).toContain("reply to:");
      expect((await gate(holder)).status).toBe(401);
    } finally {
      vmState();
      writeFileSync(finishFile, "finish");
      for (const bot of bots) {
        await api("POST", `/api/bots/${bot.id}/interrupt`, {}); await idle(bot.id);
        await api("DELETE", `/api/bots/${bot.id}`);
      }
      vpsState();
      await api("PUT", "/api/config", { vps: { sshAlias: "", independentScreens: true } });
    }
  });

  it.each(["wake", "removed", "missing-auto"])("chat selection starts or provisions an own VPS computer (%s) only after selecting it", async state => {
    vmState(); vpsState(); rmSync(dumpFile, { force: true }); rmSync(finishFile, { force: true });
    const { bot } = await api("POST", "/api/bots", { name: "Chat VPS selection", modelSelection: VPS_MODEL });
    try {
      await api("PUT", "/api/config", { vps: { sshAlias: "fixture-vps" } });
      await api("PATCH", `/api/bots/${bot.id}`, { computer: "browser", browser: false });
      vpsState({ containers: state === "missing-auto" ? {} : { [bot.id]: "stopped" } });
      await api("POST", `/api/bots/${bot.id}/messages`, { text: "Open Chromium on the VPS computer" });
      const before: any = await dump();
      if (computer(before)) expect(await relayAnswers(computer(before))).toBe(true);
      const token = agentsEnv(before.mcpConfig.mcpServers.agents).DUSK_COMMS_TOKEN;
      const options = await (await fetch(base + "/api/internal/computer/select", { headers: { authorization: `Bearer ${token}` } })).json() as any;
      expect(options.options.find((option: any) => option.surface === "cloud")).toMatchObject({ available: true, ready: false,
        canStart: state !== "missing-auto", canCreate: state === "missing-auto" });
      expect(readVpsState().actions ?? []).toEqual([]);
      // removed after it was offered: the pick makes it again
      if (state === "removed") vpsState({ containers: {} });
      const result = await fetch(base + "/api/internal/computer/select", { method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ surface: state === "missing-auto" ? "auto" : "cloud" }) });
      expect(await result.json()).toMatchObject({ status: "pending", surface: "cloud" });
      if (computer(before)) expect(await relayAnswers(computer(before))).toBe(false);
      expect((await fetch(base + "/api/internal/computer/select", { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
      // the pick starts it at once, while the turn ends, so the continuation finds it awake
      await until(() => readVpsState().actions ?? [], actions => actions.length > 0);
      expect(readVpsState().actions).toEqual([{ action: state === "wake" ? "start" : "create", ownerId: bot.id }]);
      rmSync(dumpFile, { force: true });
      rmSync(driverLog, { force: true });
      writeFileSync(finishFile, "finish");
      const continued: any = await dump();
      expect(computer(continued), "the continuation is offered the VPS computer").toBeTruthy();
      expect((await driverCallsFor(bot.id))[0]).toMatchObject({ alias: "fixture-vps", call: { name: "get_screen_size" }, held: false });
      expect(continued.argv[continued.argv.indexOf("--model") + 1]).toBe(before.argv[before.argv.indexOf("--model") + 1]);
      await idle(bot.id);
      expect(readVpsState().actions).toEqual([{ action: state === "wake" ? "start" : "create", ownerId: bot.id }]);
      expect(await relayAnswers(computer(continued))).toBe(false);
      rmSync(dumpFile, { force: true });
      rmSync(driverLog, { force: true });
      await api("POST", `/api/bots/${bot.id}/messages`, { text: "Inspect the page on the same VPS computer" });
      expect(computer(await dump())).toBeTruthy();
      expect(await driverCallsFor(bot.id)).toHaveLength(1);
      await idle(bot.id);
      expect(readVpsState().actions).toHaveLength(1);
    } finally {
      writeFileSync(finishFile, "finish");
      await api("POST", `/api/bots/${bot.id}/interrupt`, {}); await idle(bot.id);
      await api("DELETE", `/api/bots/${bot.id}`);
      vpsState();
      await api("PUT", "/api/config", { vps: { sshAlias: "" } });
    }
  }, 45_000);

  // Linux accepts only its own validated runtime descriptor, which a fixture cannot forge.
  it.skipIf(process.platform === "linux")("mounts a channel speaker's own This computer destination behind the control gate", async () => {
    const { bots, group } = await room();
    mkdirSync(dirname(cuaDescriptor), { recursive: true });
    writeFileSync(cuaDescriptor, JSON.stringify({ mode: "embedded", socketPath: "/fixture/cua.sock", mcpCommand: "/fixture/cua-driver", mcpArgs: ["mcp"], mcpEnv: {} }));
    await appHandsItOver();
    try {
      await api("PATCH", `/api/bots/${bots[0].id}`, { computer: "local" });
      await send(group.id);
      const sent = await dump() as { systemPrompt: string };
      const c = computer(sent);
      expect(c).toBeTruthy();
      expect(c.env.DUSK_CUA_COMMAND).toBe("/fixture/cua-driver");
      expect(c.args.some((arg: string) => arg.includes("container-mcp"))).toBe(false);
      expect(sent.systemPrompt).toContain("You can act on the user's computer");
      expect(sent.systemPrompt).toContain("tell them it is on this computer");
      expect((await gate(c)).status).toBe(200);
      writeFileSync(finishFile, "finish");
      await idle(bots[0].id);
      expect((await gate(c)).status).toBe(401);
      expect(JSON.stringify(await api("GET", "/api/bots?messages=30"))).not.toContain("not available in channels yet");
    } finally {
      rmSync(cuaDescriptor, { force: true });
      await appHandsItOver();
    }
  });

  // the turn goes on without screen tools instead of failing, and the bot is told this computer's apps are not available
  async function speaksWithoutThisComputer(reason: string) {
    const { bots, group } = await room();
    mkdirSync(dirname(cuaDescriptor), { recursive: true });
    writeFileSync(cuaDescriptor, JSON.stringify({ mode: "unavailable", reason }), { mode: 0o600 });
    await appHandsItOver();
    try {
      await api("PATCH", `/api/bots/${bots[0].id}`, { computer: "local" });
      await send(group.id);
      const sent: any = await dump();
      expect(sent.mcpConfig?.mcpServers?.computer).toBeUndefined();
      writeFileSync(finishFile, "finish");
      await idle(bots[0].id);
      expect(JSON.stringify(await api("GET", "/api/bots?messages=30"))).not.toContain(THIS_COMPUTER_NOT_READY);
      return JSON.stringify(sent);
    } finally {
      rmSync(cuaDescriptor, { force: true });
      await appHandsItOver();
    }
  }

  it("lets a channel speaker on This computer reply without screen tools while the computer helper is not ready", async () => {
    expect(await speaksWithoutThisComputer("embedded host failed: the computer helper did not start"))
      .toContain("Control of this computer's desktop apps is not available");
  });

  it.skipIf(process.platform === "linux")("tells a channel speaker which macOS grant is still off, instead of failing the turn", async () => {
    const sent = await speaksWithoutThisComputer("embedded host failed: Screen Recording required; grant access in System Settings and restart dusk bot");
    expect(sent).toContain("Control of this computer's desktop apps is not available");
    if (process.platform === "darwin") expect(sent).toContain("macOS has not given dusk bot Screen Recording on this Mac yet");
  });

  it("runs a channel speaker's own VPS destination on its engine, waking and reusing its computer", async () => {
    const { bots, group } = await room();
    try {
      await api("PUT", "/api/config", { vps: { sshAlias: "fixture-vps", mode: "per-bot" } });
      await api("PATCH", `/api/bots/${bots[0].id}`, { computer: "cloud", modelSelection: VPS_MODEL });
      vpsState({ containers: { [bots[0].id]: "stopped" } });
      rmSync(driverLog, { force: true });
      writeFileSync(finishFile, "finish");
      await send(group.id);
      const first = await dump();
      expect(computer(first), "the speaker is offered its VPS computer").toBeTruthy();
      expect((await driverCallsFor(bots[0].id))[0]).toMatchObject({ alias: "fixture-vps", call: { name: "get_screen_size" } });
      await idle(bots[0].id);
      expect(readVpsState().actions).toEqual([{ action: "start", ownerId: bots[0].id }]);
      expect(await relayAnswers(computer(first))).toBe(false);
      expect(JSON.stringify(await api("GET", "/api/bots?messages=30"))).not.toContain("not available in channels yet");
      rmSync(dumpFile, { force: true });
      rmSync(driverLog, { force: true });
      await send(group.id);
      expect(computer(await dump())).toBeTruthy();
      expect(await driverCallsFor(bots[0].id)).toHaveLength(1);
      await idle(bots[0].id);
      expect(readVpsState().actions).toHaveLength(1);
    } finally {
      await stop(group.id); await idle(bots[0].id);
      vpsState();
      await api("PUT", "/api/config", { vps: { sshAlias: "", mode: "shared" } });
    }
  }, 45_000);
});
