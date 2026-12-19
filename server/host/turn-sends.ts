import type { ServerResponse } from "node:http";

import type { RuntimeEvent } from "../contracts.ts";
import { SEND_MESSAGE_PATH } from "../drivers/agents-send-message-tool.ts";
import { sendCall, type SentMessage } from "../harness/status-calls.ts";
import type { json as sendJson } from "../harness/http.ts";
import { PASS } from "../routes/table.ts";

export const UNDELIVERED_NOTE = "[dusk bot: your last reply was written outside send_message, so the person never saw it. If they are owed it and your last send did not say it, send it now with send_message; otherwise send nothing.]";

export function resumeOnce(deps: { busy: () => boolean; start: (note: string) => Promise<unknown> }): void {
  setTimeout(() => {
    if (deps.busy()) return;
    deps.start(UNDELIVERED_NOTE).catch((error) => console.warn(`resume turn: ${String(error)}`));
  }, 400).unref?.();
}

export type SendOutcome = "posted" | "private" | "repeated" | "stopped" | "capped" | "refused";

/** A room turn's sends, private ones included. */
export const ROOM_SENDS_PER_TURN = 3;

const RESULTS: Record<SendOutcome | "lost", { text: string; isError?: true }> = {
  posted: { text: "Sent." },
  private: { text: "Sent privately to your person." },
  capped: { text: `Not sent: a turn in a room sends at most ${ROOM_SENDS_PER_TURN} messages. End your turn.`, isError: true },
  refused: { text: "Not sent: this room can't reach your person privately. Ask them to open their own chat with you.", isError: true },
  repeated: { text: "Not sent again: the chat already shows this message." },
  stopped: { text: "Not sent: the person stopped this turn.", isError: true },
  lost: { text: "Not sent: nothing reached the chat.", isError: true },
};

interface Turn {
  turnId?: string;
  recovery: boolean;
  outcomes: { text: string; outcome: SendOutcome }[];
  privateText: string;
  endSent: boolean;
  sentAny: boolean;
  delivered: number;
  endCall?: string;
  endArmed: boolean;
  interrupted: boolean;
}

export interface TurnSendsDeps {
  publishUnreported(threadId: string, sent: SentMessage): void;
  /** How many sends a turn in this thread may deliver; undefined for no limit. */
  sendCap?(threadId: string): number | undefined;
  interrupt(threadId: string): void;
  log?: (line: string) => void;
}

const fresh = (turnId: string | undefined, recovery: boolean, delivered = 0): Turn =>
  ({ turnId, recovery, outcomes: [], privateText: "", endSent: false, sentAny: false, delivered, endArmed: false, interrupted: false });

const endsTurn = (title: string | undefined, input: unknown) => { const send = sendCall(title, input); return send.kind === "send" && send.endTurn; };

const replyStayedPrivate = (turn: Turn) => !turn.endArmed && !turn.endSent && turn.privateText.trim() !== "";

const startsModelStep = (event: RuntimeEvent) => event.type === "content.delta" || event.type === "turn.progress" || event.type === "item.started" ||
  (event.type === "item.completed" && (event.itemType === "assistant_text" || event.itemType === "assistant_image"));

export function createTurnSends(deps: TurnSendsDeps) {
  const turns = new Map<string, Turn>();
  const resuming = new Set<string>();
  const log = deps.log ?? ((line: string) => console.info(line));
  const turnOf = (threadId: string) => turns.get(threadId) ?? turns.set(threadId, fresh(undefined, false)).get(threadId)!;
  const take = (threadId: string, text: string): SendOutcome | undefined => {
    const outcomes = turns.get(threadId)?.outcomes ?? [];
    const index = outcomes.findIndex((one) => one.text === text);
    return index < 0 ? undefined : outcomes.splice(index, 1)[0]!.outcome;
  };

  const deliver = (threadId: string, sent: SentMessage) => {
    let outcome = take(threadId, sent.text);
    if (!outcome) {
      deps.publishUnreported(threadId, sent);
      outcome = take(threadId, sent.text);
    }
    return RESULTS[outcome ?? "lost"];
  };

  return {
    mark(event: RuntimeEvent): RuntimeEvent {
      const { threadId } = event;
      if (event.type === "turn.started") {
        const prior = turns.get(threadId);
        turns.set(threadId, fresh(event.turnId, resuming.delete(threadId), prior?.turnId !== undefined && prior.turnId === event.turnId ? prior.delivered : 0));
        return event;
      }
      const turn = turns.get(threadId);
      if (!turn || (turn.turnId && event.turnId && turn.turnId !== event.turnId)) return event;
      if (event.type === "item.started" && event.itemType === "tool" && turn.endCall === undefined && endsTurn(event.title, event.input)) {
        turn.endCall = event.itemId ?? "";
        turn.endArmed = !event.itemId;
        return event;
      }
      if (!turn.endArmed) {
        if (event.type === "item.completed" && event.itemType === "tool" && event.itemId === turn.endCall) turn.endArmed = true;
        return event;
      }
      if (event.type === "turn.completed") return event.ok ? event : { ...event, ok: true, stopReason: "end_turn" };
      if (!turn.interrupted && startsModelStep(event)) {
        turn.interrupted = true;
        deps.interrupt(threadId);
      }
      return event;
    },
    isEndSendStopError(event: RuntimeEvent): boolean {
      return event.type === "runtime.error" && turns.get(event.threadId)?.interrupted === true;
    },
    stopsAfterPostToolUse(payload: Record<string, unknown>): boolean {
      return endsTurn(typeof payload.tool_name === "string" ? payload.tool_name : undefined, payload.tool_input);
    },
    tool(threadId: string): void {
      const turn = turnOf(threadId);
      turn.privateText = "";
      turn.endSent = false;
    },
    privateText(threadId: string, text: string): void {
      turnOf(threadId).privateText += text;
    },
    admits(threadId: string): boolean {
      const cap = deps.sendCap?.(threadId);
      return cap === undefined || turnOf(threadId).delivered < cap;
    },
    landed(threadId: string, sent: { text: string; endTurn?: boolean }, outcome: SendOutcome): void {
      const turn = turnOf(threadId);
      turn.outcomes.push({ text: sent.text, outcome });
      if (outcome === "stopped" || outcome === "capped" || outcome === "refused") return;
      if (outcome === "posted" || outcome === "private") {
        turn.sentAny = true;
        turn.delivered += 1;
      }
      if (sent.endTurn) turn.endSent = true;
    },
    endedNeedingResume(threadId: string, engine: string): boolean {
      const turn = turns.get(threadId);
      if (!turn) return false;
      if (turn.recovery) {
        log(`reply delivery: ${engine} ${turn.sentAny ? "recovered after the resume" : "sent nothing after the resume"}`);
        return false;
      }
      const missed = replyStayedPrivate(turn);
      if (missed) log(`reply delivery: ${engine} ended with its reply private; resuming once`);
      return missed;
    },
    resuming(threadId: string): void {
      resuming.add(threadId);
    },
    deliver,
    async route(ctx: { method: string; path: string; res: ServerResponse; json: typeof sendJson; threadId: string; readBody: () => Promise<unknown> }): Promise<typeof PASS | void> {
      if (ctx.method !== "POST" || ctx.path !== SEND_MESSAGE_PATH) return PASS;
      const body = await ctx.readBody().catch(() => null) as Record<string, unknown> | null;
      if (typeof body?.text !== "string" || !body.text.trim()) return void ctx.json(ctx.res, 400, { error: "text must be the message to send." });
      return void ctx.json(ctx.res, 200, deliver(ctx.threadId, { text: body.text, endTurn: body.end_turn === true, ...(body.to === "dm" ? { privately: true as const } : {}) }));
    },
  };
}

export type TurnSends = ReturnType<typeof createTurnSends>;
