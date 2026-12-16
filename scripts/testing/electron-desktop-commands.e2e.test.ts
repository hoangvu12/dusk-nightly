//   DUSK_ELECTRON_E2E=1 xvfb-run -a pnpm exec vitest run scripts/testing/electron-desktop-commands.e2e.test.ts
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { findAction } from "../../server/action-catalog/index.ts";
import { waitForExit } from "../../server/testing/cleanup.ts";
import { freePortBlock } from "../../server/testing/ports.ts";
import { REPO_ROOT } from "./preview-fixture.ts";

const enabled = process.env.DUSK_ELECTRON_E2E === "1";
if (!enabled) console.log("skipping the hidden desktop run: set DUSK_ELECTRON_E2E=1");

(enabled ? it : it.skip)("turns the bot dock off in the running app through its own server's route", async () => {
  const dir = mkdtempSync(join(tmpdir(), "duskbot-electron-commands-"));
  const home = join(dir, "home");
  const userData = join(dir, "electron");
  mkdirSync(home, { recursive: true });
  const port = await freePortBlock([0, 1]);
  const base = `http://127.0.0.1:${port}`;
  let log = "";
  let electron: ChildProcess | undefined;
  try {
    writeFileSync(join(dir, "blank.html"), "<title>blank</title>");
    const binary = createRequire(join(REPO_ROOT, "package.json"))("electron") as unknown as string;
    electron = spawn(binary, [REPO_ROOT, `--user-data-dir=${userData}`, "--use-mock-keychain", "--password-store=basic"], {
      cwd: REPO_ROOT,
      env: {
        PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: dir, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
        DUSK_PORT: String(port), DUSK_DEV_OWN_SERVER: "1", DUSK_DEV_SERVER_WATCH: "0", DUSK_NO_TEST_BOTS: "1", DUSK_DATA_DIR: join(dir, "data"),
        ELECTRON_START_URL: `file://${join(dir, "blank.html")}`,
        NODE_OPTIONS: `--require ${join(REPO_ROOT, "scripts", "testing", "electron-hidden.cjs")}`,
        DUSK_ERROR_REPORTS: "0", DUSK_ANALYTICS: "0", DUSK_LOG_DIR: join(dir, "logs"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    electron.stdout!.on("data", (chunk) => { log += chunk; });
    electron.stderr!.on("data", (chunk) => { log += chunk; });

    const dock = findAction("desktop.set-island-and-dock")!;
    const call = async (input: object) => {
      try {
        const response = await fetch(base + dock.path, { method: dock.method, headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
        return { status: response.status, body: await response.json() };
      } catch { return { status: 0, body: null }; }
    };
    let answer = await call({ dock: false });
    for (const end = Date.now() + 180_000; answer.status !== 200; answer = await call({ dock: false })) {
      if (Date.now() > end || electron.exitCode !== null) throw new Error(`the app's server never took the change (last ${answer.status}):\n${log.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    expect(answer.body.state).toMatchObject({ dock: false });
    expect(JSON.parse(readFileSync(join(userData, "ambient-prefs.json"), "utf8"))).toMatchObject({ dock: false });

    expect((await call({ dock: true })).body.state).toMatchObject({ dock: true });
    expect(JSON.parse(readFileSync(join(userData, "ambient-prefs.json"), "utf8"))).toMatchObject({ dock: true });
  } finally {
    if (electron && electron.exitCode === null) { electron.kill("SIGTERM"); await waitForExit(electron).catch(() => undefined); }
  }
}, 300_000);
