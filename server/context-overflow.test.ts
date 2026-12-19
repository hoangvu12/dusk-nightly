import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProviderInstance, RuntimeEvent, RuntimeEventListener, SendTurnInput } from "./contracts.ts";
import { ContextOverflow, OVERFLOW_AFTER_WORK, OVERFLOW_DEAD_END, overflowsInput } from "./context-overflow.ts";
import { EventBus } from "./harness/bus.ts";

const TOO_LONG = "Claude stopped with an error (HTTP 400; Claude says: \"Prompt is too long\")";

type Emit = (type: string, extra?: Record<string, unknown>) => void;
type Play = (emit: Emit) => void;

function engine(scripts: Play[]) {
  const listeners = new Set<RuntimeEventListener>();
  const sent: SendTurnInput[] = [];
  const interrupted: string[] = [];
  const adapter = {
    provider: "claudeAgent",
    onEvent: (listener: RuntimeEventListener) => { listeners.add(listener); return () => listeners.delete(listener); },
    sendTurn: async (input: SendTurnInput) => {
      sent.push(input);
      const turnId = `turn-${sent.length}`;
      const play = scripts[sent.length - 1];
      const emit: Emit = (type, extra = {}) => {
        for (const listener of listeners) {
          listener({ eventId: `${turnId}-${type}`, provider: "claudeAgent", threadId: input.threadId, turnId, createdAt: "2026-12-19T00:00:00Z", type, ...extra } as RuntimeEvent);
        }
      };
      setImmediate(() => play?.(emit));
      return { turnId };
    },
    interruptTurn: async (threadId: string) => { interrupted.push(threadId); },
  };
  const instance = { instanceId: "claude", driverKind: "claudeAgent", adapter } as unknown as ProviderInstance;
  return { instance, sent, interrupted };
}

const refused: Play = (emit) => {
  emit("turn.started");
  emit("runtime.error", { message: TOO_LONG });
  emit("turn.completed", { ok: false, stopReason: TOO_LONG, cost: null });
};
const refusedAfterWork: Play = (emit) => {
  emit("turn.started");
  emit("item.started", { itemType: "tool", itemId: "bash-1" });
  emit("runtime.error", { message: TOO_LONG });
  emit("turn.completed", { ok: false, stopReason: TOO_LONG, cost: null });
};
const answered: Play = (emit) => {
  emit("turn.started");
  emit("item.completed", { itemType: "assistant_text", text: "Done." });
  emit("turn.completed", { ok: true, cost: null });
};

describe("overflowsInput", () => {
  it("knows a prompt the model refused as too long for its window", () => {
    expect(overflowsInput({ message: TOO_LONG })).toBe(true);
    expect(overflowsInput({ message: "This model's maximum context length is 128000 tokens. However, your messages resulted in 130512 tokens." })).toBe(true);
    expect(overflowsInput({ message: "Codex ran out of room in the model's context window." })).toBe(true);
    expect(overflowsInput({ message: "request failed", errorCode: "context_length_exceeded" })).toBe(true);
  });

  it("leaves output caps, rate limits and other failures alone", () => {
    expect(overflowsInput({ message: "The reply hit max_tokens before it finished." })).toBe(false);
    expect(overflowsInput({ message: "Rate limit: too many tokens per minute." })).toBe(false);
    expect(overflowsInput({ message: "stream disconnected before completion" })).toBe(false);
  });
});

describe("ContextOverflow", () => {
  let stopped: boolean;
  let overflow: ContextOverflow;
  let bus: EventBus;
  let delivered: RuntimeEvent[];

  beforeEach(() => {
    stopped = false;
    overflow = new ContextOverflow({ publish: (event) => bus.publish(event) });
    bus = new EventBus(() => {}, (event) => overflow.take(event));
    delivered = [];
    bus.subscribe((event) => delivered.push(event));
  });

  afterEach(() => { bus.detachAll(); });

  const input: SendTurnInput = { threadId: "t", text: "sum the refunds", system: "You are Elo." };
  const settled = () => vi.waitFor(() => expect(delivered.some((event) => event.type === "turn.completed")).toBe(true));
  const send = (instance: ProviderInstance, fold: () => Promise<boolean>) => overflow.sendTurn({
    input,
    send: (sent) => instance.adapter.sendTurn(sent),
    interrupt: () => instance.adapter.interruptTurn("t"),
    stopped: () => stopped,
    rescue: { fold, resend: async () => ({ ...input, text: "[checkpoint]\n\nsum the refunds", sessionReset: true }) },
  });

  it("folds once and runs the same message again on a new session, shown as the first turn", async () => {
    const { instance, sent } = engine([refused, answered]);
    bus.attach([instance]);
    const fold = vi.fn(async () => true);

    await expect(send(instance, fold)).resolves.toEqual({ turnId: "turn-1" });
    await settled();

    expect(fold).toHaveBeenCalledTimes(1);
    expect(sent.map((one) => [one.text, one.sessionReset])).toEqual([["sum the refunds", undefined], ["[checkpoint]\n\nsum the refunds", true]]);
    expect(delivered.map((event) => [event.type, event.turnId])).toEqual([
      ["turn.started", "turn-1"],
      ["item.completed", "turn-1"],
      ["turn.completed", "turn-1"],
    ]);
  });

  it("does not run a turn again once it called a tool, and says the next message starts from the checkpoint", async () => {
    const { instance, sent } = engine([refusedAfterWork]);
    bus.attach([instance]);
    const fold = vi.fn(async () => true);

    await send(instance, fold);
    await settled();

    expect(fold).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
    expect(delivered.find((event) => event.type === "runtime.error")).toMatchObject({ message: OVERFLOW_AFTER_WORK });
  });

  it("says the conversation is too long when no checkpoint could be written", async () => {
    const { instance, sent } = engine([refused]);
    bus.attach([instance]);

    await send(instance, async () => false);
    await settled();

    expect(sent).toHaveLength(1);
    expect(delivered.map((event) => event.type)).toEqual(["turn.started", "runtime.error", "turn.completed"]);
    expect(delivered.find((event) => event.type === "runtime.error")).toMatchObject({ message: OVERFLOW_DEAD_END });
  });

  it("retries only once: a retry the model also refuses ends as too long", async () => {
    const { instance, sent } = engine([refused, refused]);
    bus.attach([instance]);

    await send(instance, async () => true);
    await settled();

    expect(sent).toHaveLength(2);
    expect(delivered.filter((event) => event.type === "runtime.error")).toEqual([expect.objectContaining({ turnId: "turn-1", message: OVERFLOW_DEAD_END })]);
  });

  it("writes no second summary when the engine already compacted its own context this turn: it ends as too long", async () => {
    const { instance, sent } = engine([(emit) => {
      emit("turn.started");
      emit("runtime.error", { message: TOO_LONG, nativeCompacted: true });
      emit("turn.completed", { ok: false, stopReason: TOO_LONG, cost: null });
    }]);
    bus.attach([instance]);
    const fold = vi.fn(async () => true);

    await send(instance, fold);
    await settled();

    expect(fold).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(delivered.map((event) => event.type)).toEqual(["turn.started", "runtime.error", "turn.completed"]);
    expect(delivered.find((event) => event.type === "runtime.error")).toMatchObject({ message: OVERFLOW_DEAD_END });
  });

  it("passes the refusal through untouched when the person stopped the turn", async () => {
    const { instance, sent } = engine([refused]);
    bus.attach([instance]);
    const fold = vi.fn(async () => true);
    stopped = true;

    await send(instance, fold);
    await settled();

    expect(fold).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(delivered.find((event) => event.type === "runtime.error")).toMatchObject({ message: TOO_LONG });
  });

  it("passes any other failure through as it came", async () => {
    const { instance } = engine([(emit) => {
      emit("turn.started");
      emit("runtime.error", { message: "stream disconnected before completion" });
      emit("turn.completed", { ok: false, cost: null });
    }]);
    bus.attach([instance]);
    const fold = vi.fn(async () => true);

    await send(instance, fold);
    await settled();

    expect(fold).not.toHaveBeenCalled();
    expect(delivered.map((event) => event.type)).toEqual(["turn.started", "runtime.error", "turn.completed"]);
  });
});
