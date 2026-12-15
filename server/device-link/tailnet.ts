import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";

import { tailscaleCandidates, tailscaleEnvironment } from "../../apps/companion/src/listener.ts";
import { throwawayWorkspace } from "../env-path.ts";

export interface TailnetNode {
  userId: number;
  hostName: string;
  address: string;
  online: boolean;
}

export interface Tailnet {
  self: TailnetNode;
  peers: TailnetNode[];
}

export function tailscaleCli(dataDir: string): string | null {
  const named = process.env.DUSK_TAILSCALE_CLI?.trim();
  if (named) return named;
  if (throwawayWorkspace(dataDir)) return null;
  return tailscaleCandidates().find((cli) => !isAbsolute(cli) || existsSync(cli)) ?? null;
}

function runJson(cli: string, args: string[]): Promise<unknown> {
  const [file, argv] = /\.(?:ts|mjs|js)$/.test(cli) ? [process.execPath, [cli, ...args]] : [cli, args];
  return new Promise((resolve) => {
    execFile(file, argv, { timeout: 5_000, killSignal: "SIGKILL", windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: tailscaleEnvironment() }, (error, stdout) => {
      if (error) return resolve(null);
      try { resolve(JSON.parse(String(stdout))); } catch { resolve(null); }
    });
  });
}

const field = (value: unknown, key: string): unknown => (value && typeof value === "object" ? Reflect.get(value, key) : undefined);

function nodeOf(raw: unknown): TailnetNode | null {
  const userId = field(raw, "UserID"), hostName = field(raw, "HostName"), ips = field(raw, "TailscaleIPs");
  const address = Array.isArray(ips) ? ips.find((ip): ip is string => typeof ip === "string" && ip.includes(".")) : undefined;
  if (typeof userId !== "number" || typeof hostName !== "string" || !address) return null;
  return { userId, hostName, address, online: field(raw, "Online") === true };
}

export async function readTailnet(cli: string): Promise<Tailnet | null> {
  const status = await runJson(cli, ["status", "--json"]);
  if (field(status, "BackendState") !== "Running") return null;
  const self = nodeOf(field(status, "Self"));
  if (!self) return null;
  const peers = Object.values(field(status, "Peer") ?? {}).map(nodeOf).filter((peer): peer is TailnetNode => peer !== null);
  return { self, peers };
}

export async function tailnetUserOf(cli: string, address: string): Promise<number | null> {
  const id = field(field(await runJson(cli, ["whois", "--json", address]), "UserProfile"), "ID");
  return typeof id === "number" ? id : null;
}
