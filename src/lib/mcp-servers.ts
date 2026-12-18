import { useEffect, useSyncExternalStore } from "react";

import { api } from "@/state/store";
import { CLAUDE_CODE_MCP_PREFIX } from "../../shared/app-settings";

export interface McpServerSummary {
  name: string;
  enabled: boolean;
  /** The bot whose own server this is. */
  bot?: string;
  /** The bots it is off for, because it doesn't start for them. */
  offFor?: string[];
  claudeCode?: true;
}

let cached: { servers: McpServerSummary[] | null; claudeCode: string[]; error: boolean } = { servers: null, claudeCode: [], error: false };
let inflight: Promise<McpServerSummary[]> | null = null;
let generation = 0;
const listeners = new Set<() => void>();
const snapshot = () => cached;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function updateMcpServers(servers: McpServerSummary[]): void {
  generation += 1;
  inflight = null;
  cached = { ...cached, servers: servers.map(({ name, enabled, bot, offFor }) => ({ name, enabled: Boolean(enabled), ...(bot ? { bot } : {}), ...(offFor?.length ? { offFor } : {}) })), error: false };
  for (const listener of listeners) listener();
}

export function loadMcpServers(force = false): Promise<McpServerSummary[]> {
  if (!force && cached.servers && !cached.error) return Promise.resolve(cached.servers);
  if (!force && inflight) return inflight;
  const requestGeneration = ++generation;
  inflight = api("/api/mcp/servers")
    .then((result) => {
      if (requestGeneration === generation) {
        cached = { ...cached, claudeCode: result.claudeCode ?? [] };
        updateMcpServers(result.servers ?? []);
      }
      return cached.servers ?? [];
    })
    .catch(() => {
      if (requestGeneration === generation) {
        cached = { ...cached, error: true };
        for (const listener of listeners) listener();
      }
      return cached.servers ?? [];
    })
    .finally(() => {
      if (requestGeneration === generation) inflight = null;
    });
  return inflight;
}

export function useMcpServers(): { servers: McpServerSummary[] | null; claudeCode: string[]; error: boolean; refresh: () => Promise<McpServerSummary[]> } {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    void loadMcpServers(true);
  }, []);
  return { ...current, refresh: () => loadMcpServers(true) };
}

export function mcpServersOfBot(all: McpServerSummary[], botId: string, claudeCode: readonly string[] = []): McpServerSummary[] {
  return [...all.filter((server) => !server.bot || server.bot === botId), ...claudeCode.map((name) => ({ name, enabled: true, claudeCode: true as const }))];
}

export function claudeCodeFor(claudeCode: readonly string[], instances: ReadonlyArray<{ instanceId: string; driverKind: string }>, bot: { modelSelection: { instanceId: string } }): readonly string[] {
  return instances.find((instance) => instance.instanceId === bot.modelSelection.instanceId)?.driverKind === "claudeAgent" ? claudeCode : [];
}

export const mcpServerLabel = (server: McpServerSummary): string => (server.claudeCode ? server.name.slice(CLAUDE_CODE_MCP_PREFIX.length) : server.name);

export function mcpServersForBot(all: McpServerSummary[], own: string[] | null | undefined, botId: string): McpServerSummary[] {
  const enabled = mcpServersOfBot(all, botId).filter((server) => server.enabled);
  if (own == null) return enabled;
  return enabled.filter((server) => own.includes(server.name));
}
