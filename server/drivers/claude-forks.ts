import type { CacheWarmPingResult } from "../contracts.ts";
import { type KeepWarmContract, runKeepWarmPing } from "./claude-keepwarm.ts";

interface LiveSession { sessionId: string | null; turn: boolean; busy: boolean }

export function claudeForks(deps: {
  cli: string;
  contracts: Map<string, KeepWarmContract>;
  holds: Map<string, number>;
  live(threadId: string): LiveSession | null;
  armIdle(threadId: string): void;
  supports(flag: "--fork-session" | "--no-session-persistence"): boolean;
}) {
  return {
    closed(threadId: string): void {
      deps.contracts.delete(threadId);
      deps.holds.delete(threadId);
    },
    adapter: {
      ping: async (threadId: string, options?: { signal?: AbortSignal }): Promise<CacheWarmPingResult> => {
        const live = deps.live(threadId);
        const contract = deps.contracts.get(threadId);
        if (!live || !contract || !live.sessionId) return { ok: false, reason: "the conversation's Claude session has closed" };
        if (live.busy) return { ok: false, reason: "a turn is running", busy: true };
        if (!deps.supports("--fork-session") || !deps.supports("--no-session-persistence")) {
          return { ok: false, reason: "this Claude Code is too old to fork a session; update Claude Code" };
        }
        return runKeepWarmPing({ cli: deps.cli, contract, sessionId: live.sessionId, signal: options?.signal });
      },
      hold: (threadId: string, until: number | null): boolean => {
        if (until === null) deps.holds.delete(threadId);
        else deps.holds.set(threadId, until);
        const live = deps.live(threadId);
        if (!live) return false;
        if (!live.turn) deps.armIdle(threadId);
        return true;
      },
    },
  };
}
