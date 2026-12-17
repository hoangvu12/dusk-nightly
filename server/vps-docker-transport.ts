import { existsSync } from "node:fs";
import { augmentedPath } from "./env-path.ts";
import { killCliTree, spawnCli } from "./procs.ts";
import type { VpsCommandOptions } from "./vps-computer.ts";
import { hostLabel } from "./computer-hosts.ts";
import { COMPUTER_UNREACHABLE } from "../shared/computer-unreachable.ts";

/** Root's copy of the installer on a server the link service set up; `--repair` brings its units and docker gate back. */
export const SERVER_REPAIR_SCRIPT = "/usr/local/lib/duskbot/install.sh";
export const SERVER_REPAIR_COMMAND = `sudo sh ${SERVER_REPAIR_SCRIPT} --repair`;

// a Go docker client reports a connection its daemon (or the docker gate in front of it) closed without an answer as
// a bare EOF; a restarting gate or daemon shows as a refused or missing socket for a second or two
const TRANSIENT = /timed out|connection reset by peer|broken pipe|: EOF\b|\bunexpected EOF\b|connect: connection refused|connect: no such file or directory|docker gate: docker (?:is not reachable|closed the connection|could not be asked)/i;

export function isTransientDockerTransport(message: string): boolean {
  return TRANSIENT.test(message);
}

/** Runs a read-only docker call again after a transient transport failure, waiting `delays` ms before each retry. */
export async function retryTransient<T>(run: () => Promise<T>, delays: readonly number[] = [400, 1_500]): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try { return await run(); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt >= delays.length || !isTransientDockerTransport(message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

/** The problem a person reads when docker could not be asked; the raw transport words go to the log only. */
export function dockerUnreachableProblem(
  message: string,
  where: { thisServer: boolean; alias: string | null },
  repairable: () => boolean = () => existsSync(SERVER_REPAIR_SCRIPT),
): string {
  console.warn(`vps computer: docker could not be asked on ${where.thisServer ? "this server" : where.alias ?? "the VPS"}: ${message.replace(/[^\s@]+@/g, "").replace(/\s+/g, " ").trim().slice(0, 400)}`);
  if (where.thisServer) {
    return repairable() ? `${COMPUTER_UNREACHABLE} If it keeps happening, run ${SERVER_REPAIR_COMMAND} on the server.` : COMPUTER_UNREACHABLE;
  }
  const box = (where.alias && hostLabel(where.alias)) ?? where.alias ?? "The VPS";
  if (/cooldown/i.test(message)) {
    return `${box} is in a cooldown and refuses connections for now, so the bot has no computer until it ends. Try again later.`;
  }
  if (/timed out/i.test(message)) {
    return `${box} didn't answer in time. Check that it is online and reachable over SSH from this computer, then try again. No computer was reset.`;
  }
  return `Docker on ${box} can't be reached over SSH right now. Check that ${box} is online and Docker is running on it, then try again.`;
}

const GATE_SOCKET = /^unix:\/\/\/run\/(duskbot|openmausbot)-docker\/docker\.sock$/;

/**
 * DOCKER_HOST with the docker gate's socket under whichever name this server has: an install from before the rename
 * listens under /run/openmausbot-docker, a newer one under /run/duskbot-docker, and a server unit can carry either.
 */
export function gateDockerHost(host: string | undefined, socketExists: (path: string) => boolean = existsSync): string | undefined {
  const match = host ? GATE_SOCKET.exec(host.trim()) : null;
  if (!match) return host;
  const path = host!.trim().slice("unix://".length);
  if (socketExists(path)) return host;
  const other = `/run/${match[1] === "duskbot" ? "openmausbot" : "duskbot"}-docker/docker.sock`;
  return socketExists(other) ? `unix://${other}` : host;
}

/** Whether DOCKER_HOST is a docker gate's socket, under either name. */
export function isGateSocket(host: string | undefined): boolean {
  return /\/(?:duskbot|openmausbot)-docker\/docker\.sock$/.test(host?.trim() ?? "");
}

// ssh + docker need this long to tear down a remote exec over a WAN; an orphaned exec keeps the driver socket busy.
export const COMMAND_TIMEOUT_TERM_GRACE_MS = 5_000;

const STREAM_CAP_CHARS = 16 * 1024 * 1024;

function tailCollector() {
  const chunks: string[] = [];
  let total = 0;
  return {
    push(chunk: string) {
      chunks.push(chunk);
      total += chunk.length;
      for (;;) {
        const first = chunks[0];
        if (chunks.length < 2 || first === undefined || total - first.length < STREAM_CAP_CHARS) break;
        chunks.shift();
        total -= first.length;
      }
    },
    text(): string {
      return chunks.join("").slice(-STREAM_CAP_CHARS);
    },
  };
}

export const cancelledCommand = () => Object.assign(new Error("Docker-over-SSH command cancelled"), { name: "AbortError", status: 499 });

export function runDocker(docker: { command: string; args: string[] }, options: VpsCommandOptions): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnCli(docker.command, docker.args, {
      shell: false,
      env: { ...process.env, PATH: augmentedPath(), ...(process.env.DOCKER_HOST ? { DOCKER_HOST: gateDockerHost(process.env.DOCKER_HOST) } : {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout = tailCollector();
    const stderr = tailCollector();
    let settled = false;
    let failure: Error | null = null;
    let timeout: ReturnType<typeof setTimeout>;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      finish();
    };
    const fail = (error: Error) => {
      if (settled || failure) return;
      failure = error;
      clearTimeout(timeout);
      // ssh can hold these pipes after Docker exits; stop only this command's process group (SSH masters detach from it).
      const cleaned = () => {
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        settle(() => reject(error));
      };
      void killCliTree(child, COMMAND_TIMEOUT_TERM_GRACE_MS).then(cleaned, cleaned);
    };
    const abort = () => fail(cancelledCommand());
    timeout = setTimeout(() => fail(new Error("Docker-over-SSH command timed out")), options.timeoutMs ?? 120_000);
    timeout.unref?.();

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr.push(chunk);
    });
    child.stdin.on("error", (error) => {
      fail(new Error(`Docker-over-SSH stdin failed: ${error.message}`));
    });
    child.on("error", (error) => {
      fail(new Error(`Docker-over-SSH could not start: ${error.message}`));
    });
    child.on("close", (code, signal) => {
      if (failure) return;
      settle(() => {
        if (code === 0) return resolve({ stdout: stdout.text(), stderr: stderr.text() });
        const detail = stderr.text().trim().slice(-1000);
        reject(new Error(detail || `Docker-over-SSH exited ${code ?? signal ?? "without a status"}`));
      });
    });
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    try {
      if (!failure) child.stdin.end(options.input);
    } catch (error) {
      fail(new Error(`Docker-over-SSH stdin failed: ${error instanceof Error ? error.message : String(error)}`));
    }
  });
}
