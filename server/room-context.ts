import type { ModelCatalog } from "./contracts.ts";
import { contextWindowFor } from "./context-budget.ts";
import { sessionIdlePolicy } from "./drivers/session-idle.ts";

export type RoomMemberContext = { tokens: number; window: number };

type Measured = RoomMemberContext & { instanceId?: string; at: number };

export type RoomContextClock = {
  idleMs?: number;
  heldUntil?: (threadId: string) => number | undefined;
  now?: () => number;
};

export class RoomContextTracker {
  private threads = new Map<string, Map<string, Measured>>();
  private dispatchedOn = new Map<string, Map<string, string>>();
  private readonly clock: RoomContextClock;
  private readonly idleMs: number;

  constructor(clock: RoomContextClock = {}) {
    this.clock = clock;
    this.idleMs = clock.idleMs ?? Math.max(sessionIdlePolicy("CLAUDE").idleMs, sessionIdlePolicy("ACP").idleMs);
  }

  record(threadId: string, botId: string, reading: { tokens?: number; window?: number } | undefined, model: string | undefined, catalog?: ModelCatalog): void {
    const tokens = reading?.tokens;
    if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens <= 0) return;
    const members = this.threads.get(threadId) ?? new Map<string, Measured>();
    const instanceId = this.dispatchedOn.get(threadId)?.get(botId);
    members.set(botId, {
      tokens: Math.trunc(tokens),
      window: contextWindowFor(model, catalog, reading?.window),
      ...(instanceId ? { instanceId } : {}),
      at: this.now(),
    });
    this.threads.set(threadId, members);
  }

  member(threadId: string, botId: string): RoomMemberContext | undefined {
    const current = this.live(threadId, botId);
    return current && { tokens: current.tokens, window: current.window };
  }

  /** Each engine keeps one warm process per thread, so this turn closes the other members' processes on its engine. */
  dispatched(threadId: string, botId: string, instanceId: string): void {
    const engines = this.dispatchedOn.get(threadId) ?? new Map<string, string>();
    engines.set(botId, instanceId);
    this.dispatchedOn.set(threadId, engines);
    const members = this.threads.get(threadId);
    if (!members) return;
    for (const [other, reading] of members) {
      // A reading from before its engine was known is assumed to share it.
      if (other === botId || (reading.instanceId && reading.instanceId !== instanceId)) continue;
      members.delete(other);
    }
    if (!members.size) this.threads.delete(threadId);
  }

  private now(): number {
    return this.clock.now?.() ?? Date.now();
  }

  private live(threadId: string, botId: string): Measured | undefined {
    const members = this.threads.get(threadId);
    const current = members?.get(botId);
    if (!members || !current) return undefined;
    if (this.now() < Math.max(current.at + this.idleMs, this.clock.heldUntil?.(threadId) ?? 0)) return current;
    members.delete(botId);
    if (!members.size) this.threads.delete(threadId);
    return undefined;
  }
}
