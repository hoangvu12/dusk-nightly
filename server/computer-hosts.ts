import { createHash } from "node:crypto";

import { E2B_COMPUTER_ALIAS_PREFIX } from "../shared/computers.ts";
import type { BotRecord } from "./store.ts";

export const AUTO_HOST_PREFIX = "dusk-auto-";

export interface ComputerHosts {
  wake(computerId: string, botId: string): Promise<void>;
  activity(computerId: string, botId: string): void;
  ownerHasComputers(): boolean;
  settleAuto(botId: string): Promise<void>;
  autoActivity(botId: string): void;
  threadComputerAlias(botId: string, threadId: string): string | null;
  label(host: string, owner: HostOwner | undefined): string | null;
  inSshConfig(host: string): boolean;
}

export type HostOwner = { kind: "e2b"; computerId: string; botId: string } | { kind: "auto"; botId: string };

const ownersByHost = new Map<string, HostOwner>();
let hosts: ComputerHosts | null = null;

export function serveComputerHosts(next: ComputerHosts | null): void {
  hosts = next;
}

const botKey = (botId: string) => createHash("sha256").update(botId).digest("hex").slice(0, 12);

export function isSandboxPerBotAlias(alias: string): boolean {
  return alias.startsWith(E2B_COMPUTER_ALIAS_PREFIX);
}

export function e2bBotHost(computerAlias: string, botId: string): string {
  const host = `${computerAlias}-${botKey(botId)}`;
  ownersByHost.set(host, { kind: "e2b", computerId: computerAlias.slice(E2B_COMPUTER_ALIAS_PREFIX.length), botId });
  return host;
}

export const autoHostName = (botId: string) => `${AUTO_HOST_PREFIX}${botKey(botId)}`;

export function autoBotHost(botId: string): string | null {
  if (!hosts?.ownerHasComputers()) return null;
  const host = autoHostName(botId);
  ownersByHost.set(host, { kind: "auto", botId });
  return host;
}

export function withThreadComputer<T extends Pick<BotRecord, "id" | "threadId" | "vpsAlias">>(bot: T | null): T | null {
  const alias = bot && hosts?.threadComputerAlias(bot.id, bot.threadId);
  return bot && alias ? { ...bot, vpsAlias: alias } : bot;
}

export function prepareHostForDesktop(host: string): Promise<void> | null {
  const owner = ownersByHost.get(host);
  if (!owner || !hosts) return null;
  return owner.kind === "auto" ? hosts.settleAuto(owner.botId) : hosts.wake(owner.computerId, owner.botId);
}

export function createdOnDesktopStart(host: string | null): boolean {
  return Boolean(host && ownersByHost.has(host));
}

export function awaitsFirstStart(host: string): boolean {
  return Boolean(hosts && ownersByHost.has(host) && !hosts.inSshConfig(host));
}

export function hostLabel(host: string): string | null {
  return hosts?.label(host, ownersByHost.get(host)) ?? null;
}

export function hostActivity(host: string): void {
  const owner = ownersByHost.get(host);
  if (owner?.kind === "e2b") hosts?.activity(owner.computerId, owner.botId);
  else if (owner?.kind === "auto") hosts?.autoActivity(owner.botId);
}
