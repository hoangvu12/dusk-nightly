import { createHash } from "node:crypto";

import { E2B_COMPUTER_ALIAS_PREFIX } from "../shared/computers.ts";

export interface E2bHosts {
  wake(computerId: string, botId: string): Promise<void>;
  activity(computerId: string, botId: string): void;
}

const botsByHost = new Map<string, { computerId: string; botId: string }>();
let hosts: E2bHosts | null = null;

export function serveE2bHosts(next: E2bHosts | null): void {
  hosts = next;
}

export function isSandboxPerBotAlias(alias: string): boolean {
  return alias.startsWith(E2B_COMPUTER_ALIAS_PREFIX);
}

export function e2bBotHost(computerAlias: string, botId: string): string {
  const host = `${computerAlias}-${createHash("sha256").update(botId).digest("hex").slice(0, 12)}`;
  botsByHost.set(host, { computerId: computerAlias.slice(E2B_COMPUTER_ALIAS_PREFIX.length), botId });
  return host;
}

export function prepareHostForDesktop(host: string): Promise<void> | null {
  const bot = botsByHost.get(host);
  return bot && hosts ? hosts.wake(bot.computerId, bot.botId) : null;
}

export function createdOnDesktopStart(host: string | null): boolean {
  return Boolean(host && botsByHost.has(host));
}

export function e2bHostActivity(host: string): void {
  const bot = botsByHost.get(host);
  if (bot) hosts?.activity(bot.computerId, bot.botId);
}
