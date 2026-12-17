import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { FAKE_SSH_RUNS_DOCKER_ON_BOX } from "../scripts/testing/fake-ssh-box.ts";
import { writeFileAtomic } from "./atomic.ts";
import { VPS_OUTDATED_HINT } from "./desktop-updates.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";
import { VPS_CONTAINER_LABEL, VPS_MANAGED_LABEL, vpsContainerName } from "./vps-computer.ts";
import { agentsEnv } from "./testing/mounted-mcp.ts";
import { askMountedComputer } from "./testing/mounted-computer.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// Two VPS hosts that answer like Docker over SSH: neither has the image for this release, old-vps holds a bot's container on
// the previous one and new-vps none. The sealed server gives its children no system folder on PATH, and sed lives there.
const FAKE_DOCKER = `#!/bin/sh
PATH="/usr/bin:/bin:$PATH"
printf '%s\\n' "$*" >> "$FAKE_DOCKER_LOG"
case "$*" in
  *" image inspect "*) echo "Error response from daemon: No such image: duskbot" >&2; exit 1 ;;
  *" container ls "*) ;;
  "-H ssh://old-vps inspect "*) for arg in "$@"; do name="$arg"; done; sed "s|__NAME__|$name|g" "$FAKE_DOCKER_DIR/vps-container.json" ;;
  *" inspect "*) for arg in "$@"; do name="$arg"; done; echo "Error: No such object: $name" >&2; exit 1 ;;
  *) echo "unexpected docker invocation: $*" >&2; exit 64 ;;
esac
`;
const OLD_VPS_CONTAINER = JSON.stringify([{
  Id: "c".repeat(64), Name: "/__NAME__", Image: `sha256:${"d".repeat(64)}`,
  Config: { Image: "localhost/duskbot/cua-local-vm:driver-0.20.0-v5", Env: ["VNC_PW=fixture"],
    Labels: { [VPS_MANAGED_LABEL]: "1", [VPS_CONTAINER_LABEL]: "__NAME__" } },
  State: { Running: true }, NetworkSettings: { Networks: { bridge: { IPAddress: "172.17.0.9" } } }, Mounts: [], HostConfig: {},
}]);

describe.skipIf(process.platform === "win32")("a bot's old VPS desktop after an app update, never swapped for the person's own computer", () => {
  let home = "";
  let data = "";
  let stateFile = "";
  let dumpFile = "";
  let finishFile = "";
  let fakeBin = "";
  let output = "";
  let child: ChildProcess | null = null;
  let base = "";

  const vm = (state: Record<string, unknown>) => writeFileAtomic(stateFile, JSON.stringify(state));
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method, headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as any };
  };
  const apiOk = async (method: string, path: string, body?: unknown) => {
    const result = await api(method, path, body);
    expect(result.status, `${method} ${path}: ${JSON.stringify(result.body)}`).toBeLessThan(400);
    return result.body;
  };
  async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean, what: string, timeoutMs = 20_000): Promise<T> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const value = await read();
      if (accept(value)) return value;
      if (Date.now() >= end) throw new Error(`${what} never happened: ${JSON.stringify(value)}\n${output.slice(-2000)}`);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  }
  /** The dump is rewritten by every dispatch; this waits for the turn that was sent `text`. */
  const dumpFor = (text: string) => until<any>(() => {
    if (!existsSync(dumpFile)) return null;
    try {
      const sent = JSON.parse(readFileSync(dumpFile, "utf8"));
      return JSON.stringify(sent.prompt ?? "").includes(text) ? sent : null;
    } catch { return null; }
  }, Boolean, `the turn for "${text}"`);
  const idle = (botId: string, threadId: string) => until(() => api("GET", "/api/bots?messages=0").then(({ body }) =>
    body.bots.find((bot: any) => bot.id === botId)?.tasks.find((task: any) => task.threadId === threadId)), task => !task?.busy, "the turn ending");
  const send = async (botId: string, text: string) => {
    const { task } = await apiOk("POST", `/api/bots/${botId}/tasks`, {});
    await apiOk("POST", `/api/bots/${botId}/messages`, { text, threadId: task.threadId });
    return task.threadId as string;
  };
  const finish = async (botId: string, threadId: string) => {
    writeFileSync(finishFile, "finish");
    await idle(botId, threadId);
    rmSync(finishFile, { force: true });
  };

  async function start() {
    const port = await freePortBlock([0, 1]);
    base = `http://127.0.0.1:${port}`;
    output = "";
    // Started as the desktop app starts its own server, so this computer really is on offer and must still be withheld.
    const proc = spawn(process.execPath, ["--import", pathToFileURL(join(ROOT, "server/testing/group-local-vm-hooks.mjs")).href,
      "--import", pathToFileURL(join(ROOT, "server/testing/desktop-parent.mjs")).href, join(ROOT, "server/index.ts")], {
      cwd: ROOT, env: {
        PATH: dirname(process.execPath), ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        HOME: home, USERPROFILE: home, DUSK_DATA_DIR: data,
        APPDATA: join(home, "appdata"), LOCALAPPDATA: join(home, "localappdata"),
        TEMP: home, TMP: home, TMPDIR: home,
        DUSK_PORT: String(port), DUSK_WEBHOOK_PORT: String(port + 1), DUSK_STATIC_DIR: join(home, "static"), DUSK_TEST_VM_STATE: stateFile,
        DUSK_TEST_DESKTOP_CUA_CONNECTION: join(home, "user-data", "cua-connection.json"), DUSK_EXTRA_PATH: fakeBin,
        FAKE_DOCKER_DIR: fakeBin, FAKE_DOCKER_LOG: join(fakeBin, "docker.log"), DUSK_TEST_SEALED_PATH: "1",
      }, stdio: ["ignore", "pipe", "pipe"],
    });
    child = proc;
    proc.stdout!.on("data", chunk => { output += chunk; });
    proc.stderr!.on("data", chunk => { output += chunk; });
    await until(async () => {
      if (proc.exitCode !== null) throw new Error(`server exited during boot:\n${output}`);
      try { return (await fetch(base + "/api/health")).ok; } catch { return false; }
    }, Boolean, "the server starting");
    // Chief first makes the seeded bot its team's Chief, which answers a teammate's failed run with a Problems to look at turn
    // of its own that quotes the failed request, on this computer: dumpFor would take it for the turn under test. Stepped
    // down, each dump is the test's own. Only the first boot finds it a Chief.
    const seeded = (await apiOk("GET", "/api/bots?messages=0")).bots.find((bot: any) => bot.chiefOfStaff);
    if (seeded) await apiOk("PATCH", `/api/bots/${seeded.id}`, { chiefOfStaff: false });
  }
  async function stop() {
    if (!child) return;
    const proc = child;
    child = null;
    writeFileSync(finishFile, "finish");
    await waitForExit(proc, { signal: "SIGTERM" });
    rmSync(finishFile, { force: true });
  }

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "dusk-desktop-updates-"));
    data = join(home, "data");
    stateFile = join(home, "vm.json");
    dumpFile = join(home, "dump.json");
    finishFile = join(home, "finish");
    fakeBin = join(home, "fakebin");
    mkdirSync(data);
    mkdirSync(fakeBin);
    mkdirSync(join(home, "static", "assets"), { recursive: true });
    writeFileSync(join(home, "static", "index.html"), "<title>Old desktops</title>");
    writeFileSync(join(home, "static", "assets", "test.css"), "body{}");
    writeFileSync(join(fakeBin, "docker"), FAKE_DOCKER, { mode: 0o755 });
    chmodSync(join(fakeBin, "docker"), 0o755);
    writeFileSync(join(fakeBin, "ssh"), `#!${process.execPath}\n${FAKE_SSH_RUNS_DOCKER_ON_BOX}process.exit(64);\n`, { mode: 0o755 });
    writeFileSync(join(fakeBin, "vps-container.json"), OLD_VPS_CONTAINER);
    // This computer's own desktop is on offer, as on a Mac with computer control turned on.
    mkdirSync(join(home, "user-data"), { recursive: true });
    writeFileSync(join(home, "user-data", "cua-connection.json"), JSON.stringify({
      mode: "embedded", status: "ready", socketPath: join(home, "cua.sock"),
      mcpCommand: "/fixture/cua-driver", mcpArgs: ["mcp"], mcpEnv: {},
    }), { mode: 0o600 });
    writeFileSync(join(data, "config.json"), JSON.stringify({ features: { llmThreadTitles: false }, instances: { claude: {
      driver: "claudeAgent", config: { cli: join(ROOT, "server/testing/fake-claude-cli.ts") },
      environment: { FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_DUMP: dumpFile, FAKE_CLAUDE_SLOW_FINISH_GATE: finishFile },
    } } }));
  });
  afterAll(async () => {
    await stop();
    if (home) await removeTempDir(home);
  });
  afterEach(async () => {
    await stop();
    rmSync(dumpFile, { force: true });
  });

  // A bot on its own server while the default is new-vps: a check made on the default would find nothing there to update.
  it.each([
    { server: "the default VPS", name: "Old VPS Bot", defaultAlias: "old-vps", botAlias: undefined },
    { server: "its own VPS", name: "Own VPS Bot", defaultAlias: "new-vps", botAlias: "old-vps" },
  ])("never lands an Auto chat on this computer while its desktop on $server runs an older version", async ({ name, defaultAlias, botAlias }) => {
    // a bot an earlier case left behind would meet this case's default VPS and start updating its desktop there
    const config = readFileSync(join(data, "config.json"));
    data = join(home, `data-${defaultAlias}-${botAlias ?? "default"}`);
    mkdirSync(data);
    writeFileSync(join(data, "config.json"), config);
    // No Local VM can be made either, so without the rule the turn would fall through to this computer.
    vm({ noContainers: true });
    rmSync(join(fakeBin, "docker.log"), { force: true });
    await start();
    // per-bot: a fresh install's shared workspace computer is not this bot's own desktop
    expect((await api("PUT", "/api/config", { vps: { sshAlias: defaultAlias, mode: "per-bot" } })).status).toBe(200);
    const { bot } = await apiOk("POST", "/api/bots", { name, browser: false });
    // a VPS action the server started by itself can hold the lifecycle a moment, and an alias change waits for it
    await expect.poll(async () => {
      const patched = await api("PATCH", `/api/bots/${bot.id}`, { cloudBackend: "vps", computer: null, ...(botAlias ? { vpsAlias: botAlias } : {}) });
      return patched.status === 409 && patched.body?.code === "server_busy" ? "server_busy" : patched.status;
    }, { timeout: 20_000, interval: 250 }).toBe(200);
    const threadId = await send(bot.id, "Check the VPS desktop.");
    const sent = await dumpFor("Check the VPS desktop.");
    const offered = sent.mcpConfig?.mcpServers?.computer;
    expect(offered?.url, "the VPS's tools are offered, and this computer never stands in for it").toMatch(/\/api\/internal\/mcp-http\/computer$/);
    writeFileSync(join(fakeBin, "docker.log"), "");
    void askMountedComputer(offered, "tools/call", { name: "get_screen_size", arguments: {} }).catch(() => undefined);
    await expect.poll(() => existsSync(join(fakeBin, "docker.log")) ? readFileSync(join(fakeBin, "docker.log"), "utf8") : "", { timeout: 20_000 })
      .toContain(`-H ssh://old-vps inspect ${vpsContainerName(bot.id)}`);
    // Nor can the bot pick it: select_computer offers this computer to no bot whose own desktop awaits its update.
    const token = agentsEnv(sent.mcpConfig.mcpServers.agents).DUSK_COMMS_TOKEN as string;
    const select = (method: "GET" | "POST") => fetch(`${base}/api/internal/computer/select`, {
      method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(method === "POST" ? { body: JSON.stringify({ surface: "auto" }) } : {}),
    }).then(async (response) => ({ status: response.status, body: await response.json() as any }));
    const options = (await select("GET")).body.options as any[];
    // a bot with a VPS on Auto is offered only its VPS
    expect(options.map(option => option.surface)).toEqual(["cloud"]);
    expect(options.find(option => option.surface === "cloud").reason).toContain(VPS_OUTDATED_HINT);
    const picked = await select("POST");
    expect(picked.body.surface).not.toBe("local");
    await finish(bot.id, threadId);
  }, 60_000);
});
