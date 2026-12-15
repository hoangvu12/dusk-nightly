import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { launchVerificationServer } from "../scripts/control-dusk.ts";
import { BOT_DESKTOP_IMAGE, BOT_DESKTOP_MODE_LABEL, BOT_DESKTOP_NETWORK } from "../shared/bot-desktop.ts";
import { botDesktopVolume } from "./bot-desktop.ts";
import { vpsContainerName } from "./vps-computer.ts";

const alias = process.env.DUSK_LIVE_SSH_BOX ?? "";
const sshConfig = process.env.DUSK_LIVE_SSH_CONFIG ?? join(userInfo().homedir, ".ssh", "config");
const sshBinary = ["/usr/bin/ssh", "/bin/ssh"].find((path) => existsSync(path));
const SSH_CONNECTION_FAILED = 255;
const RETRIES_WHILE_BOX_WAKES = 3;

function onBox(...docker: string[]): { ok: boolean; out: string } {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return { ok: true, out: execFileSync("ssh", ["-F", sshConfig, "-T", "-o", "BatchMode=yes", "--", alias, ["docker", ...docker].join(" ")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 }).trim() };
    } catch (error) {
      const failure = error as { status?: number; stderr?: unknown };
      if (failure.status === SSH_CONNECTION_FAILED && attempt <= RETRIES_WHILE_BOX_WAKES) { execFileSync("sleep", ["5"]); continue; }
      return { ok: false, out: String(failure.stderr ?? error) };
    }
  }
}

it.skipIf(!alias || !sshBinary || process.platform === "win32")("with DUSK_LIVE_SSH_BOX=<ssh alias with a known host key> (and DUSK_LIVE_SSH_CONFIG=<its ssh config>): creates a Desktop on that box, screenshots it through cua-driver, opens take control and removes all it made", async () => {
  const imageWasThere = onBox("image", "inspect", "--format", "{{.Id}}", BOT_DESKTOP_IMAGE).ok;
  const networkWasThere = onBox("network", "inspect", "--format", "{{.Id}}", BOT_DESKTOP_NETWORK).ok;
  const here = mkdtempSync(join(tmpdir(), "dusk-live-ssh-"));
  symlinkSync(sshBinary!, join(here, "ssh"));
  const fixture = await launchVerificationServer({}, undefined, { binDir: here, host: "ssh://127.0.0.1:1", sshKey: join(here, "unused-key"), staticDir: here });
  mkdirSync(join(fixture.info.dataDir, ".ssh"), { recursive: true });
  writeFileSync(join(fixture.info.dataDir, ".ssh", "config"), `Include ${JSON.stringify(sshConfig)}\n`);
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(fixture.info.url + path, {
      method, headers: { "content-type": "application/json", origin: fixture.info.url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10 * 60_000),
    });
    return { status: response.status, body: await response.json() as any };
  };
  let containerName = "";
  const timings: Record<string, number> = {};
  const timed = async <T>(label: string, step: () => Promise<T>) => { const started = Date.now(); try { return await step(); } finally { timings[label] = Date.now() - started; } };
  try {
    expect((await api("PUT", "/api/config", { vps: { sshAlias: alias, mode: "per-bot" } })).status).toBe(200);
    const bot = (await api("POST", "/api/bots", { name: "Live SSH box" })).body.bot as { id: string };
    containerName = vpsContainerName(bot.id);
    expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "cloud", browser: false })).status).toBe(200);

    const created = await timed("create", () => api("POST", `/api/bots/${bot.id}/computer/provision`, {}));
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body).toMatchObject({ ready: true, desktop: "bot-desktop", sshAlias: alias });
    const labels = onBox("inspect", "--format", "'{{json .Config.Labels}}'", containerName);
    expect(labels.ok, labels.out).toBe(true);
    const mode = (JSON.parse(labels.out) as Record<string, string>)[BOT_DESKTOP_MODE_LABEL];
    expect(["strict", "free"]).toContain(mode);

    const screenshot = await timed("screenshot", () => api("POST", `/api/bots/${bot.id}/computer/screenshot`, {}));
    expect(screenshot.status, JSON.stringify(screenshot.body)).toBe(200);
    expect(screenshot.body.format).toMatch(/^(png|jpeg)$/);
    expect(Buffer.from(screenshot.body.png, "base64").length).toBeGreaterThan(1_000);

    const lease = crypto.randomUUID();
    expect((await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "take", controlLeaseId: lease })).body.owned).toBe(true);
    const joined = await timed("take control", () => api("POST", `/api/bots/${bot.id}/computer/join`, {}));
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    const viewer = await fetch(new URL(joined.body.joinUrl).origin + "/vnc.html", { signal: AbortSignal.timeout(20_000) });
    expect(viewer.status).toBe(200);
    expect((await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "release", controlLeaseId: lease })).body.released).toBe(true);

    const removed = await timed("remove", () => api("POST", `/api/bots/${bot.id}/computer/remove`, {}));
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    process.stdout.write(`${JSON.stringify({ box: alias, mode, timingsMs: timings, screenshot: screenshot.body.format, screenshotBytes: Buffer.from(screenshot.body.png, "base64").length })}\n`);
  } finally {
    await fixture.close();
    rmSync(here, { recursive: true, force: true });
    if (containerName) {
      onBox("rm", "-f", containerName);
      onBox("volume", "rm", "-f", botDesktopVolume(containerName));
    }
    if (!networkWasThere) onBox("network", "rm", BOT_DESKTOP_NETWORK);
    if (!imageWasThere) onBox("image", "rm", BOT_DESKTOP_IMAGE);
    expect(containerName && onBox("ps", "-a", "--filter", `name=${containerName}`, "--format", "{{.ID}}").out).toBe("");
    expect(containerName && onBox("volume", "ls", "--filter", `name=${botDesktopVolume(containerName)}`, "--format", "{{.Name}}").out).toBe("");
  }
}, 15 * 60_000);
