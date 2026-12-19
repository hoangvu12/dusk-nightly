import type { RuntimeEvent, SendTurnInput, TurnStartResult } from "./contracts.ts";
import { retriedTurnEvent, type RetriedTurn } from "./quick-model-fallback.ts";

const OVERFLOW_CODES = new Set(["context_length_exceeded", "contextWindowExceeded", "ContextWindowExceededError", "ContextLengthError", "ContextOverflowError"]);
const OVERFLOW_WORDS = /prompt is too long|input is too long|maximum context length|context (?:window|length) (?:exceeded|limit)|exceeds? (?:the )?(?:model'?s )?(?:maximum )?context|ran out of room in the model'?s context window|context_length_exceeded|too many (?:input )?tokens/i;
const NOT_INPUT = /max_tokens|output (?:token|length)|maximum output|rate.?limit|per minute/i;

export function overflowsInput(event: { message: string; errorCode?: string }): boolean {
  if (event.errorCode?.split(":").some((code) => OVERFLOW_CODES.has(code))) return true;
  return OVERFLOW_WORDS.test(event.message) && !NOT_INPUT.test(event.message);
}

export const OVERFLOW_DEAD_END = "This conversation is too long for the model to continue as sent. Edit your message to send less, or reset the conversation.";
export const OVERFLOW_AFTER_WORK = "This conversation ran out of room in the model's context partway through this reply. The earlier messages are now summarized: retry to carry on, or reset the conversation.";

function showsWorkDone(event: RuntimeEvent): boolean {
  if (event.synthetic) return false;
  return event.type === "content.delta" || event.type === "item.started" || event.type === "item.updated" ||
    event.type === "item.completed" || event.type === "request.opened";
}

export interface OverflowRescue {
  fold: () => Promise<boolean>;
  resend: () => Promise<SendTurnInput>;
}

interface Armed extends RetriedTurn {
  input: SendTurnInput;
  send: (input: SendTurnInput, retry: boolean) => Promise<TurnStartResult>;
  interrupt: () => Promise<void>;
  stopped: () => boolean;
  rescue: OverflowRescue;
  phase: "first" | "overflowed" | "retrying";
  showedWork: boolean;
  held: RuntimeEvent[];
}

export interface ContextOverflowDeps {
  publish: (event: RuntimeEvent) => void;
  log?: (line: string) => void;
}

export class ContextOverflow {
  private readonly armed = new Map<string, Armed>();
  private readonly deps: ContextOverflowDeps;

  constructor(deps: ContextOverflowDeps) {
    this.deps = deps;
  }

  sendTurn(turn: Pick<Armed, "input" | "send" | "interrupt" | "stopped" | "rescue">): Promise<TurnStartResult> {
    const armed: Armed = { ...turn, phase: "first", showedWork: false, held: [] };
    this.armed.set(turn.input.threadId, armed);
    return turn.send(turn.input, false).then((sent) => {
      armed.turnId ??= sent.turnId;
      return sent;
    }, (error: unknown) => {
      if (this.armed.get(turn.input.threadId) === armed) this.armed.delete(turn.input.threadId);
      throw error;
    });
  }

  take(event: RuntimeEvent): boolean {
    const armed = this.armed.get(event.threadId);
    if (!armed || !event.turnId) return false;
    if (armed.phase === "first") {
      if (!armed.turnId && event.type === "turn.started") armed.turnId = event.turnId;
      if (event.turnId !== armed.turnId) return false;
      if (showsWorkDone(event)) armed.showedWork = true;
      if (event.type === "runtime.error" && overflowsInput(event) && event.nativeCompacted) {
        this.deps.publish({ ...event, message: OVERFLOW_DEAD_END });
        return true;
      }
      if (event.type === "runtime.error" && overflowsInput(event)) {
        armed.phase = "overflowed";
        armed.held.push(event);
        return true;
      }
      if (event.type === "turn.completed") this.forget(armed);
      return false;
    }
    if (armed.phase === "overflowed") {
      if (event.turnId !== armed.turnId) return false;
      armed.held.push(event);
      if (event.type === "turn.completed") void this.recover(armed);
      return true;
    }
    if (event.turnId === armed.turnId) return true;
    const kept = retriedTurnEvent(armed, event);
    if (kept === null) return false;
    if (kept === "dropped") return true;
    this.deps.publish(kept.type === "runtime.error" && overflowsInput(kept) ? { ...kept, message: OVERFLOW_DEAD_END } : kept);
    if (kept.type === "turn.completed") this.forget(armed);
    return true;
  }

  private forget(armed: Armed): void {
    if (this.armed.get(armed.input.threadId) === armed) this.armed.delete(armed.input.threadId);
  }

  private release(armed: Armed, message?: string): void {
    this.forget(armed);
    for (const event of armed.held) {
      this.deps.publish(message && event.type === "runtime.error" && overflowsInput(event) ? { ...event, message } : event);
    }
  }

  private async recover(armed: Armed): Promise<void> {
    const { threadId } = armed.input;
    if (armed.stopped()) return this.release(armed);
    let folded = false;
    try {
      folded = await armed.rescue.fold();
    } catch (error) {
      this.deps.log?.(`context overflow on ${threadId}: no checkpoint (${error instanceof Error ? error.message : String(error)})`);
    }
    if (this.armed.get(threadId) !== armed) return;
    if (armed.stopped()) return this.release(armed);
    if (!folded) return this.release(armed, OVERFLOW_DEAD_END);
    if (armed.showedWork) return this.release(armed, OVERFLOW_AFTER_WORK);
    try {
      const input = await armed.rescue.resend();
      if (this.armed.get(threadId) !== armed) return;
      armed.phase = "retrying";
      const sent = await armed.send(input, true);
      armed.retryTurnId ??= sent.turnId;
      if (armed.stopped()) void armed.interrupt().catch(() => {});
    } catch (error) {
      this.deps.log?.(`context overflow on ${threadId}: the retry did not start (${error instanceof Error ? error.message : String(error)})`);
      if (this.armed.get(threadId) === armed) this.release(armed, OVERFLOW_DEAD_END);
    }
  }
}
