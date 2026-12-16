import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BOT_DESKTOP_HOME } from "../shared/bot-desktop.ts";
import { provisionBotDesktop } from "./bot-desktop.ts";
import { E2B_API_URL } from "./e2b-api.ts";
import { createE2bSandboxes, E2B_TEMPLATE } from "./e2b-sandboxes.ts";
import { vpsDockerCommand } from "./vps-ssh.ts";

const LIVE = process.env.DUSK_E2B_LIVE === "1";
const API_KEY = process.env.E2B_API_KEY ?? "";
const RUN = `dusk-live-${randomBytes(6).toString("hex")}`;
const BOTS = ["live-bot-a", "live-bot-b"] as const;
const DESKTOP = "dusk-live-desktop";
const PAGE_PORT = 8765;
const PAGE_SERVER = `import http.server
class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        known = "dusk_login=yes" in (self.headers.get("Cookie") or "")
        self.send_response(200)
        if not known:
            self.send_header("Set-Cookie", "dusk_login=yes; Max-Age=86400; Path=/")
        self.end_headers()
        self.wfile.write(b"<p>welcome back</p>" if known else b"<p>logged in</p>")
http.server.HTTPServer(("127.0.0.1", ${PAGE_PORT}), Page).serve_forever()`;

const execFileAsync = promisify(execFile);
const host = (botId: string) => `dusk-e2b-live-${botId}`;

function e2b(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(new URL(path, E2B_API_URL), { ...init, headers: { "X-API-Key": API_KEY, ...init.headers } });
}

describe.skipIf(!LIVE)("E2B sandboxes against the real E2B", () => {
  let dataDir: string;
  let sandboxes: ReturnType<typeof createE2bSandboxes>;
  let clock = Date.now();

  async function docker(botId: string, args: string[], timeoutMs = 120_000): Promise<string> {
    const configPath = join(dataDir, "ssh_config");
    writeFileSync(configPath, sandboxes.hostBlocks());
    const { command, args: argv } = vpsDockerCommand(["-H", `ssh://${host(botId)}`, ...args], configPath);
    return (await execFileAsync(command, argv, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 })).stdout;
  }
  const asDesktopUser = (botId: string, argv: string[], timeoutMs?: number, detach = false) =>
    docker(botId, ["exec", ...(detach ? ["-d"] : []), "-u", "1000", "-e", `HOME=${BOT_DESKTOP_HOME}`, DESKTOP, ...argv], timeoutMs);
  const openPage = (botId: string) =>
    asDesktopUser(botId, [
      "timeout", "60", "/usr/lib/chromium/chromium", "--no-sandbox", `--user-data-dir=${BOT_DESKTOP_HOME}/.config/chromium`,
      "--headless=new", "--use-mock-keychain", "--password-store=basic", "--dump-dom", `http://127.0.0.1:${PAGE_PORT}/`,
    ], 90_000);

  beforeAll(() => {
    dataDir = mkdtempSync(join(tmpdir(), "dusk-e2b-live-"));
    sandboxes = createE2bSandboxes({
      dir: join(dataDir, "e2b"),
      apiKey: () => API_KEY,
      hostFor: host,
      template: process.env.DUSK_E2B_TEMPLATE || E2B_TEMPLATE,
      now: () => clock,
      tags: { duskRun: RUN },
    });
  });

  afterAll(async () => {
    const left: string[] = [];
    try {
      await Promise.allSettled(BOTS.map((bot) => sandboxes.remove(bot)));
      const listed = await e2b(`/v2/sandboxes?metadata=${encodeURIComponent(`duskRun=${RUN}`)}&state=running,paused`);
      expect(listed.status, "listing this run's sandboxes failed; check the E2B dashboard").toBe(200);
      for (const sandbox of await listed.json() as Array<{ sandboxID: string }>) {
        const killed = await e2b(`/sandboxes/${sandbox.sandboxID}`, { method: "DELETE" });
        if (killed.status !== 204 && killed.status !== 404) left.push(`${sandbox.sandboxID} (HTTP ${killed.status})`);
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
    expect(left, "sandboxes this run could not kill; kill them in the E2B dashboard").toEqual([]);
  }, 120_000);

  it("gives each bot its own sandbox whose Desktop keeps a page's login cookie and a saved file across a pause", async () => {
    expect(API_KEY, "E2B_API_KEY must be set").not.toBe("");
    const [botA, botB] = BOTS;
    await Promise.all(BOTS.map((bot) => sandboxes.wake(bot)));
    const ids = JSON.parse(readFileSync(join(dataDir, "e2b", "sandboxes.json"), "utf8")) as Record<string, { sandboxId: string }>;
    expect(ids[botA]!.sandboxId).not.toBe(ids[botB]!.sandboxId);
    expect((await docker(botA, ["info", "--format", "{{.ServerVersion}}"])).trim()).not.toBe("");

    await provisionBotDesktop((args, timeoutMs) => docker(botA, args, timeoutMs ?? 120_000).then((stdout) => ({ stdout })), {
      containerName: DESKTOP, imageId: null, labels: [`dusk.live-test=${RUN}`], viewerSecret: randomBytes(12).toString("hex"),
    });
    await asDesktopUser(botA, ["python3", "-c", PAGE_SERVER], undefined, true);
    await asDesktopUser(botA, ["sh", "-c", `until python3 -c 'import socket; socket.create_connection(("127.0.0.1", ${PAGE_PORT}))' 2>/dev/null; do sleep 0.2; done`], 30_000);
    expect(await openPage(botA)).toContain("logged in");
    await asDesktopUser(botA, ["sh", "-c", "echo kept > \"$HOME/saved.txt\""]);

    clock += 15 * 60_000;
    await sandboxes.sweep();
    const detail = await (await e2b(`/sandboxes/${ids[botA]!.sandboxId}`)).json() as { state: string };
    expect(detail.state).toBe("paused");

    await sandboxes.wake(botA);
    expect((await asDesktopUser(botA, ["cat", `${BOT_DESKTOP_HOME}/saved.txt`])).trim()).toBe("kept");
    expect(await openPage(botA)).toContain("welcome back");
  }, 30 * 60_000);
});
