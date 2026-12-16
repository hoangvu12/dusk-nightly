import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import { createE2bApi, E2B_API_URL, E2bApiError, sandboxAddress, type E2bApi, type E2bEndpoints, type E2bSandbox } from "./e2b-api.ts";
import { SPAWNED_PROXIES } from "./proxy-paths.ts";
import { sshConfigPath } from "./vps-ssh.ts";

export const E2B_TEMPLATE = "dusk-desktop";
export const SSH_BRIDGE_PORT = 8081;
const SANDBOX_USER = "user";
const SANDBOX_TAG = { dusk: "bot-desktop" };
const IDLE_PAUSE_MS = 15 * 60_000;
// E2B Hobby ends a run after one hour and loses it unless paused first.
const RUN_PAUSE_MS = 55 * 60_000;
// E2B pauses on its own at this timeout (autoPause) if this server is gone when the pause is due.
const E2B_TIMEOUT_SECONDS = 59 * 60;
const SWEEP_EVERY_MS = 60_000;
const CREATE_BLOCK_MS = 15 * 60_000;

interface SandboxRecord {
  sandboxId: string;
  runningSince: number;
  paused?: true;
}

interface Running {
  runningSince: number;
  lastActivity: number;
}

export interface E2bSandboxesOptions {
  dir: string;
  apiKey: () => string | Promise<string>;
  hostFor: (botId: string) => string;
  template?: string;
  endpoints?: E2bEndpoints;
  now?: () => number;
  tags?: Record<string, string>;
}

export function createE2bSandboxes(options: E2bSandboxesOptions) {
  const now = options.now ?? Date.now;
  const endpoints = options.endpoints ?? { apiUrl: E2B_API_URL };
  const { dir } = options;
  const recordsPath = join(dir, "sandboxes.json");
  const running = new Map<string, Running>();
  const inFlight = new Map<string, Promise<void>>();
  let createBlock: { until: number; key: string; message: string } | null = null;
  let sweeper: ReturnType<typeof setInterval> | null = null;

  const readRecords = (): Record<string, SandboxRecord> => {
    try { return JSON.parse(readFileSync(recordsPath, "utf8")) as Record<string, SandboxRecord>; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
  };
  const writeRecords = (records: Record<string, SandboxRecord>) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = `${recordsPath}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(records, null, 2), { mode: 0o600 });
    renameSync(temp, recordsPath);
  };
  const setRecord = (botId: string, record: SandboxRecord | null) => {
    const records = readRecords();
    if (record) records[botId] = record;
    else delete records[botId];
    writeRecords(records);
  };
  const botDir = (botId: string) => join(dir, botHash(botId));
  const api = async (): Promise<{ api: E2bApi; key: string }> => {
    const key = (await options.apiKey()).trim();
    if (!key) throw new Error("E2B is not set up: add E2B in Settings > Computers.");
    return { api: createE2bApi(endpoints, key), key };
  };

  const authorize = async (e2b: E2bApi, sandbox: E2bSandbox, botId: string) =>
    e2b.uploadFile(sandbox, `/home/${SANDBOX_USER}/.ssh/authorized_keys`, SANDBOX_USER, await ensureKey(botDir(botId)));

  async function adopt(e2b: E2bApi, botId: string): Promise<{ sandbox: E2bSandbox; record: SandboxRecord } | null> {
    const [sandboxId] = await e2b.list({ ...SANDBOX_TAG, duskBot: botHash(botId), ...options.tags }).catch((error: unknown) => {
      throw new Error(keyRefused(error) ? KEY_REFUSED : `E2B could not list this bot's sandboxes: ${apiMessage(error)}`, { cause: error });
    });
    if (!sandboxId) return null;
    const { sandbox } = await e2b.connect(sandboxId, E2B_TIMEOUT_SECONDS);
    await authorize(e2b, sandbox, botId);
    const record = { sandboxId, runningSince: now() };
    setRecord(botId, record);
    return { sandbox, record };
  }

  async function create(e2b: E2bApi, key: string, botId: string): Promise<{ sandbox: E2bSandbox; record: SandboxRecord }> {
    if (createBlock && createBlock.key === key && now() < createBlock.until) throw new Error(createBlock.message);
    await ensureKey(botDir(botId));
    let sandbox: E2bSandbox;
    try {
      sandbox = await e2b.create({
        templateID: options.template ?? E2B_TEMPLATE,
        timeout: E2B_TIMEOUT_SECONDS,
        autoPause: true,
        network: { allowPublicTraffic: false },
        metadata: { ...SANDBOX_TAG, duskBot: botHash(botId), ...options.tags },
      });
    } catch (error) {
      const message = createRefusal(error);
      createBlock = { until: now() + CREATE_BLOCK_MS, key, message };
      throw new Error(message, { cause: error });
    }
    try {
      await authorize(e2b, sandbox, botId);
    } catch (error) {
      await e2b.kill(sandbox.sandboxID).catch(() => undefined);
      throw new Error(`E2B's new sandbox did not take this bot's SSH key: ${apiMessage(error)}`, { cause: error });
    }
    const record = { sandboxId: sandbox.sandboxID, runningSince: now() };
    setRecord(botId, record);
    return { sandbox, record };
  }

  async function wake(botId: string): Promise<void> {
    const { api: e2b, key } = await api();
    let record: SandboxRecord | undefined = readRecords()[botId];
    let sandbox: E2bSandbox | null = null;
    if (record) {
      try {
        const connected = await e2b.connect(record.sandboxId, E2B_TIMEOUT_SECONDS);
        sandbox = connected.sandbox;
        if (connected.resumed || record.paused) {
          record = { sandboxId: record.sandboxId, runningSince: connected.resumed ? now() : record.runningSince };
          setRecord(botId, record);
        }
      } catch (error) {
        if (!(error instanceof E2bApiError && error.status === 404)) throw new Error(`E2B could not resume this bot's sandbox: ${apiMessage(error)}`, { cause: error });
        setRecord(botId, null);
        record = undefined;
      }
    }
    if (!sandbox || !record) ({ sandbox, record } = await adopt(e2b, botId) ?? await create(e2b, key, botId));
    writeFileSync(join(botDir(botId), "bridge.json"), JSON.stringify(sandboxAddress(endpoints, sandbox, SSH_BRIDGE_PORT, "wss")), { mode: 0o600 });
    running.set(botId, { runningSince: record.runningSince, lastActivity: now() });
  }

  async function pause(botId: string): Promise<void> {
    const record = readRecords()[botId];
    if (!record || record.paused) return;
    const { api: e2b } = await api();
    const outcome = await e2b.pause(record.sandboxId).then(() => "paused" as const, pauseOutcome);
    if (outcome === "retryNextSweep") return;
    setRecord(botId, outcome === "gone" ? null : { ...record, paused: true });
    running.delete(botId);
  }

  return {
    wake(botId: string): Promise<void> {
      const live = running.get(botId);
      if (live) {
        live.lastActivity = now();
        return Promise.resolve();
      }
      const pending = inFlight.get(botId);
      if (pending) return pending;
      const started = wake(botId).finally(() => inFlight.delete(botId));
      inFlight.set(botId, started);
      return started;
    },
    activity(botId: string): void {
      const live = running.get(botId);
      if (live) live.lastActivity = now();
    },
    async sweep(): Promise<void> {
      const due = [...running].filter(([botId, run]) => !inFlight.has(botId)
        && (now() - run.lastActivity >= IDLE_PAUSE_MS || now() - run.runningSince >= RUN_PAUSE_MS));
      await Promise.all(due.map(([botId]) => pause(botId).catch(() => undefined)));
    },
    bots: (): string[] => Object.keys(readRecords()),
    pause: (botId: string) => inFlight.has(botId) ? Promise.resolve() : pause(botId),
    async leave(botId: string): Promise<void> {
      await this.pause(botId);
      if (!readRecords()[botId]?.paused) return;
      setRecord(botId, null);
      rmSync(botDir(botId), { recursive: true, force: true });
    },
    async removeEverywhere(): Promise<void> {
      const { api: e2b } = await api();
      const ids = new Set([...Object.values(readRecords()).map((record) => record.sandboxId), ...await e2b.list({ ...SANDBOX_TAG, ...options.tags })]);
      for (const id of ids) await e2b.kill(id).catch((error: unknown) => { if (!(error instanceof E2bApiError && error.status === 404)) throw error; });
      running.clear();
      writeRecords({});
    },
    async remove(botId: string): Promise<void> {
      const record = readRecords()[botId];
      running.delete(botId);
      if (record) {
        const { api: e2b } = await api();
        await e2b.kill(record.sandboxId).catch((error: unknown) => { if (!(error instanceof E2bApiError && error.status === 404)) throw error; });
        setRecord(botId, null);
      }
      rmSync(botDir(botId), { recursive: true, force: true });
    },
    hostBlocks(): string {
      return Object.keys(readRecords()).map((botId) => this.hostBlock(botId, options.hostFor(botId))).join("");
    },
    hostBlock(botId: string, host: string): string {
      const record = readRecords()[botId];
      if (!record) return "";
      return [
        `Host ${host}`,
        `  HostName ${record.sandboxId}`,
        `  User ${SANDBOX_USER}`,
        `  IdentityFile ${sshConfigPath(join(botDir(botId), "id_ed25519"))}`,
        "  IdentitiesOnly yes",
        `  ProxyCommand ${sshConfigPath(ensureProxyCommand(dir))} ${sshConfigPath(join(botDir(botId), "bridge.json"))}`,
        `  HostKeyAlias ${options.hostFor(botId)}`,
        `  UserKnownHostsFile ${sshConfigPath(join(botDir(botId), "known_hosts"))}`,
        "  StrictHostKeyChecking accept-new",
        "",
      ].join("\n");
    },
    start(): void {
      sweeper ??= setInterval(() => { void this.sweep(); }, SWEEP_EVERY_MS);
      sweeper.unref?.();
    },
    stop(): void {
      if (sweeper) clearInterval(sweeper);
      sweeper = null;
    },
  };
}

export type E2bSandboxes = ReturnType<typeof createE2bSandboxes>;

function botHash(botId: string): string {
  return createHash("sha256").update(botId).digest("hex").slice(0, 16);
}

function pauseOutcome(error: unknown): "gone" | "alreadyPaused" | "retryNextSweep" {
  if (!(error instanceof E2bApiError)) throw error;
  if (error.status === 404) return "gone";
  return error.status === 409 ? "alreadyPaused" : "retryNextSweep";
}

function apiMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const KEY_REFUSED = "E2B did not accept the API key. Check the E2B key in Settings > Computers.";
const keyRefused = (error: unknown) => error instanceof E2bApiError && error.status === 401;

function createRefusal(error: unknown): string {
  if (keyRefused(error)) return KEY_REFUSED;
  const detail = apiMessage(error);
  if (error instanceof E2bApiError && (error.status === 402 || error.status === 403 || /credit|billing|quota|limit/i.test(detail))) {
    return `E2B refused to create a sandbox (${detail}). The E2B account may be out of credit or at its sandbox limit; add credit or free a sandbox in the E2B dashboard. dusk bot will not try again for 15 minutes.`;
  }
  return `E2B could not create a sandbox (${detail}). dusk bot will not try again for 15 minutes.`;
}

const execFileAsync = promisify(execFile);

async function ensureKey(botDir: string): Promise<string> {
  const keyPath = join(botDir, "id_ed25519");
  try { return readFileSync(`${keyPath}.pub`, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  mkdirSync(botDir, { recursive: true, mode: 0o700 });
  await execFileAsync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "dusk-e2b", "-f", keyPath], { timeout: 30_000 });
  return readFileSync(`${keyPath}.pub`, "utf8");
}

const shellQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

/** In the desktop app process.execPath is Electron, and ssh gives its ProxyCommand only ssh's own environment. */
function ensureProxyCommand(dir: string): string {
  const windows = process.platform === "win32";
  const path = join(dir, windows ? "e2b-ssh-bridge.cmd" : "e2b-ssh-bridge.sh");
  const text = windows
    ? `@set ELECTRON_RUN_AS_NODE=1\r\n@"${process.execPath}" "${SPAWNED_PROXIES.e2bSshBridge}" %*\r\n`
    : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${shellQuote(process.execPath)} ${shellQuote(SPAWNED_PROXIES.e2bSshBridge)} "$@"\n`;
  if (!existsSync(path) || readFileSync(path, "utf8") !== text) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(path, text, { mode: 0o700 });
  }
  return path;
}
