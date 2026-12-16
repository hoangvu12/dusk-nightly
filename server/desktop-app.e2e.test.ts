import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { findAction } from "./action-catalog/index.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OPEN_AT_LOGIN = findAction("desktop.set-open-at-login")!;
const ISLAND = findAction("desktop.set-island-and-dock")!;

const running: { child: ChildProcess; home: string }[] = [];

afterEach(async () => {
  for (const { child, home } of running.splice(0)) {
    await waitForExit(child, { signal: "SIGTERM" });
    await removeTempDir(home);
  }
});

async function startServer({ withApp }: { withApp: boolean }) {
  const home = mkdtempSync(join(tmpdir(), "dusk-desktop-app-"));
  const data = join(home, "data");
  const appDir = join(home, "app");
  mkdirSync(data);
  mkdirSync(join(home, "static"));
  writeFileSync(join(home, "static", "index.html"), "<title>Desktop app</title>");
  writeFileSync(join(data, "devices.json"), JSON.stringify({ self: { name: "Desktop D" } }));
  const port = await freePortBlock([0, 1]);
  const base = `http://127.0.0.1:${port}`;
  let output = "";
  const child = spawn(process.execPath, [
    ...(withApp ? ["--import", pathToFileURL(join(ROOT, "server/testing/desktop-parent.mjs")).href] : []),
    join(ROOT, "server/index.ts"),
  ], {
    cwd: ROOT,
    env: {
      PATH: dirname(process.execPath), HOME: home, USERPROFILE: home, TEMP: home, TMP: home, TMPDIR: home,
      DUSK_DATA_DIR: data, DUSK_PORT: String(port), DUSK_WEBHOOK_PORT: String(port + 1), DUSK_STATIC_DIR: join(home, "static"),
      ...(withApp ? { DUSK_TEST_DESKTOP_APP: appDir } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  running.push({ child, home });
  child.stdout!.on("data", (chunk) => { output += chunk; });
  child.stderr!.on("data", (chunk) => { output += chunk; });
  await expect.poll(async () => {
    if (child.exitCode !== null) throw new Error(`server exited during boot:\n${output}`);
    try { return (await fetch(`${base}/api/health`)).ok; } catch { return false; }
  }, { timeout: 30_000 }).toBe(true);

  const call = async (entry: typeof OPEN_AT_LOGIN, input: unknown, token?: string) => {
    const response = await fetch(base + entry.path, {
      method: entry.method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(input),
    });
    return { status: response.status, body: await response.json() };
  };
  const loginItem = join(appDir, "autostart", "duskbot.desktop");
  return { base, call, loginItem };
}

describe("settings only the desktop app holds, changed through its own server", () => {
  it("turns Open at login on and off in the app on that computer", async () => {
    const desktopD = await startServer({ withApp: true });

    expect(await desktopD.call(OPEN_AT_LOGIN, { on: true })).toEqual({ status: 200, body: { state: { available: true, on: true } } });
    expect(readFileSync(desktopD.loginItem, "utf8")).toContain("Exec=\"/opt/dusk/dusk\" --dusk-hidden");

    expect(await desktopD.call(OPEN_AT_LOGIN, { on: false })).toEqual({ status: 200, body: { state: { available: true, on: false } } });
    expect(existsSync(desktopD.loginItem)).toBe(false);
  }, 60_000);

  it("refuses a setting the app doesn't offer, or a change it can't read, and leaves the app as it was", async () => {
    const desktopD = await startServer({ withApp: true });
    await desktopD.call(OPEN_AT_LOGIN, { on: true });

    expect(await desktopD.call(ISLAND, { dock: false })).toEqual({ status: 409, body: { error: "the app on Desktop D doesn't have this setting" } });
    expect((await desktopD.call(OPEN_AT_LOGIN, { on: "no" })).status).toBe(400);
    expect(existsSync(desktopD.loginItem)).toBe(true);
  }, 60_000);

  it("takes the change only from the owner, not from a paired device without admin", async () => {
    const desktopD = await startServer({ withApp: true });
    const opened = await (await fetch(`${desktopD.base}/api/auth/pairing`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scopes: ["client"] }) })).json() as { code: string };
    const paired = await (await fetch(`${desktopD.base}/api/auth/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: opened.code }) })).json() as { token: string };

    expect((await desktopD.call(OPEN_AT_LOGIN, { on: true }, paired.token)).status).toBe(403);
    expect(existsSync(desktopD.loginItem)).toBe(false);
  }, 60_000);

  it("says the app isn't running when no desktop app started the server", async () => {
    const desktopD = await startServer({ withApp: false });

    expect(await desktopD.call(OPEN_AT_LOGIN, { on: false })).toEqual({ status: 503, body: { error: "the app on Desktop D isn't running" } });
  }, 60_000);
});
