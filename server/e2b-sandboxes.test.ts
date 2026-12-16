import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createE2bSandboxes, E2B_TEMPLATE, type E2bSandboxes } from "./e2b-sandboxes.ts";
import { startFakeE2b } from "./testing/fake-e2b.ts";

const MINUTE = 60_000;
const API_KEY = "e2b_test_key";
const SSHD_BANNER = "SSH-2.0-FakeSandboxSshd";

let dataDir: string;
let fake: Awaited<ReturnType<typeof startFakeE2b>>;
let sshd: Server;
let clock: number;

const host = (botId: string) => `dusk-e2b-test-${botId}`;

function provider(apiKey = API_KEY) {
  return createE2bSandboxes({ dir: join(dataDir, "e2b"), apiKey: () => apiKey, hostFor: host, endpoints: fake.endpoints, now: () => clock });
}

const calls = (method: string, pattern: RegExp) => fake.requests.filter((request) => request.method === method && pattern.test(request.path)).length;

function sshConfig(e2b: E2bSandboxes): string {
  const path = join(dataDir, "ssh_config");
  writeFileSync(path, e2b.hostBlocks());
  return path;
}

function sshResolves(e2b: E2bSandboxes, botId: string, option: string): string {
  const resolved = spawnSync("ssh", ["-F", sshConfig(e2b), "-G", host(botId)], { encoding: "utf8" });
  expect(resolved.status).toBe(0);
  return new RegExp(`^${option} (.*)$`, "m").exec(resolved.stdout)![1]!;
}

function sshConnect(e2b: E2bSandboxes, botId: string): Promise<string> {
  return new Promise((resolve) => execFile("ssh", ["-v", "-F", sshConfig(e2b), host(botId), "true"], { timeout: 30_000 }, (_error, _stdout, stderr) => resolve(stderr)));
}

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "dusk-e2b-"));
  clock = Date.parse("2026-12-16T09:00:00Z");
  sshd = createServer((socket) => socket.on("error", () => socket.destroy()).end(`${SSHD_BANNER}\r\n`));
  await new Promise<void>((resolve) => sshd.listen(0, "127.0.0.1", resolve));
  fake = await startFakeE2b({ apiKey: API_KEY, sshd: { host: "127.0.0.1", port: (sshd.address() as AddressInfo).port } });
});

afterEach(async () => {
  await fake.close();
  await new Promise((resolve) => sshd.close(resolve));
  rmSync(dataDir, { recursive: true, force: true });
});

describe("E2B sandboxes", () => {
  it("creates one sandbox per bot on first use from the dusk template, pausing on E2B's timeout, with the bot's SSH key installed", async () => {
    const e2b = provider();
    await e2b.wake("bot-a");
    await e2b.wake("bot-a");

    expect(fake.sandboxes.size).toBe(1);
    const [sandbox] = [...fake.sandboxes.values()];
    expect(sandbox!.create).toMatchObject({ templateID: E2B_TEMPLATE, autoPause: true, network: { allowPublicTraffic: false } });
    expect(sandbox!.create.timeout).toBeLessThan(3600);
    expect(sshResolves(e2b, "bot-a", "hostname")).toBe(sandbox!.id);
    const identity = spawnSync("ssh-keygen", ["-y", "-f", sshResolves(e2b, "bot-a", "identityfile")], { encoding: "utf8" }).stdout;
    const installed = sandbox!.files.get("/home/user/.ssh/authorized_keys");
    expect(installed?.user).toBe("user");
    expect(installed?.content.split(" ").slice(0, 2)).toEqual(identity.trim().split(" ").slice(0, 2));

    const afterRestart = provider();
    await afterRestart.wake("bot-a");
    expect(fake.sandboxes.size).toBe(1);
    expect(sshResolves(afterRestart, "bot-a", "hostname")).toBe(sandbox!.id);
    expect(calls("POST", /\/connect$/)).toBe(1);
  });

  it("gives two bots two separate sandboxes and SSH hosts", async () => {
    const e2b = provider();
    await Promise.all([e2b.wake("bot-a"), e2b.wake("bot-b")]);
    expect(fake.sandboxes.size).toBe(2);
    expect(sshResolves(e2b, "bot-a", "hostname")).not.toBe(sshResolves(e2b, "bot-b", "hostname"));
  });

  it("pauses a sandbox after 15 idle minutes and resumes it on the next screen action", async () => {
    const e2b = provider();
    await e2b.wake("bot-a");
    const [sandbox] = [...fake.sandboxes.values()];

    clock += 10 * MINUTE;
    e2b.activity("bot-a");
    clock += 14 * MINUTE;
    await e2b.sweep();
    expect(sandbox!.state).toBe("running");

    clock += MINUTE;
    await e2b.sweep();
    expect(sandbox!.state).toBe("paused");

    await e2b.wake("bot-a");
    expect(sandbox!.state).toBe("running");
    expect(fake.sandboxes.size).toBe(1);
  });

  it("pauses a busy sandbox before E2B's one-hour run limit and never kills it", async () => {
    const e2b = provider();
    await e2b.wake("bot-a");
    const [sandbox] = [...fake.sandboxes.values()];
    for (let minute = 1; minute < 55; minute++) {
      clock += MINUTE;
      e2b.activity("bot-a");
      await e2b.sweep();
      expect(sandbox!.state).toBe("running");
    }
    clock += MINUTE;
    await e2b.sweep();
    expect(sandbox!.state).toBe("paused");
    expect(calls("DELETE", /^\/sandboxes\//)).toBe(0);

    await e2b.wake("bot-a");
    clock += 54 * MINUTE;
    e2b.activity("bot-a");
    await e2b.sweep();
    expect(sandbox!.state).toBe("running");
  });

  it("says plainly when E2B refuses a create and does not ask again for every screen action", async () => {
    fake.refuseCreates(403, { code: 403, message: "Team has run out of credits" });
    const e2b = provider();
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(e2b.wake("bot-a")).rejects.toThrow(/E2B refused to create a sandbox \(Team has run out of credits\).*out of credit.*15 minutes/);
    }
    await expect(e2b.wake("bot-b")).rejects.toThrow(/out of credit/);
    expect(calls("POST", /^\/sandboxes$/)).toBe(1);

    clock += 15 * MINUTE;
    await expect(e2b.wake("bot-a")).rejects.toThrow(/out of credit/);
    expect(calls("POST", /^\/sandboxes$/)).toBe(2);
  });

  it("names the API key when E2B rejects it", async () => {
    await expect(provider("wrong").wake("bot-a")).rejects.toThrow("E2B did not accept the API key. Check the E2B key in Settings > Computers.");
    expect(fake.sandboxes.size).toBe(0);
  });

  it("kills a removed bot's sandbox", async () => {
    const e2b = provider();
    await e2b.wake("bot-a");
    await e2b.remove("bot-a");
    expect(fake.sandboxes.size).toBe(0);
    expect(e2b.hostBlocks()).toBe("");
    await e2b.wake("bot-a");
    expect(calls("POST", /^\/sandboxes$/)).toBe(2);
  });

  it("lets ssh reach the sandbox's sshd through the WebSocket bridge with the traffic access token", async () => {
    const e2b = provider();
    await e2b.wake("bot-a");
    expect(await sshConnect(e2b, "bot-a")).toContain("remote software version FakeSandboxSshd");
  });

  it("gives ssh the bridge's reason when the sandbox refuses it", async () => {
    const e2b = provider();
    await e2b.wake("bot-a");
    clock += 15 * MINUTE;
    await e2b.sweep();
    const stderr = await sshConnect(e2b, "bot-a");
    expect(stderr).toContain("E2B SSH bridge: the sandbox answered HTTP 502");
    expect(stderr).not.toContain("FakeSandboxSshd");
  });
});
