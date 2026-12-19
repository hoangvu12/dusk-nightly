// The bot's own words for its status line, from its set_status tool, however an engine spells or bridges the call. The
// call itself is never a step: the bus logs it but delivers only the label it sets.
import { SEND_MESSAGE_TOOL, STATUS_LABEL_MAX, STATUS_TOOL } from "../../shared/turn-progress.ts";
import { SERVER_PREFIXES, USE_TOOL } from "../drivers/agents-bridge.ts";
import { newId, type RuntimeEvent } from "../contracts.ts";
import { redactSecretsInText } from "../redact.ts";
import { derivedLabel, LABEL_HOLD_MS, MODEL_HOLD_MS } from "./derived-status.ts";
import type { ProgressEvent } from "./progress-gate.ts";

type Args = Record<string, unknown>;

function record(value: unknown): value is Args {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function bareName(title: string | undefined): string {
  const name = (title ?? "").trim().replace(/^mcp__.+?__/, "");
  const prefix = SERVER_PREFIXES.find((spelling) => spelling && name.startsWith(spelling));
  return prefix ? name.slice(prefix.length) : name;
}

/** A tool name, in any engine's spelling, that is the set_status tool itself. */
export function isStatusToolName(title: string | undefined): boolean {
  return bareName(title) === STATUS_TOOL;
}

function parsed(input: unknown): unknown {
  if (typeof input !== "string") return input;
  try {
    return JSON.parse(input);
  } catch {
    return undefined;
  }
}

// A driver's preview may be cut short, so the fields are also read from the text as far as it goes.
const NAME_FIELD = /"name"\s*:\s*"set_status"/;
const STATUS_FIELD = /"status"\s*:\s*"((?:[^"\\]|\\.)*)/;

function statusField(args: unknown, input: unknown): string | undefined {
  if (record(args)) return typeof args.status === "string" ? args.status : undefined;
  const match = typeof input === "string" ? STATUS_FIELD.exec(input) : null;
  if (!match) return undefined;
  try {
    return JSON.parse(`"${match[1].replace(/\\$/, "")}"`);
  } catch {
    return match[1];
  }
}

/** A tool call's status text when the call is set_status (directly, or through the bridge's use_tool); `null` for any
 * other call. The text is undefined when the call names no readable status. */
export function statusCallText(title: string | undefined, input: unknown): string | undefined | null {
  const name = bareName(title);
  const args = parsed(input);
  if (name === STATUS_TOOL) return statusField(args, input);
  if (name !== USE_TOOL) return null;
  if (record(args)) return args.name === STATUS_TOOL ? statusField(record(args.arguments) ? args.arguments : {}, undefined) : null;
  return typeof input === "string" && NAME_FIELD.test(input) ? statusField(undefined, input) : null;
}

export interface SentMessage {
  text: string;
  endTurn: boolean;
  privately?: true;
}

export type SendCall = { kind: "other" } | { kind: "unreadable" } | ({ kind: "send" } & SentMessage);

export function sendCall(title: string | undefined, input: unknown): SendCall {
  const name = bareName(title);
  const args = parsed(input);
  const message = (value: unknown): SendCall =>
    record(value) && typeof value.text === "string" && value.text.trim()
      ? { kind: "send", text: value.text, endTurn: value.end_turn === true, ...(value.to === "dm" ? { privately: true as const } : {}) }
      : { kind: "unreadable" };
  if (name === SEND_MESSAGE_TOOL) return message(args);
  if (name === USE_TOOL && record(args) && args.name === SEND_MESSAGE_TOOL) return message(args.arguments);
  return { kind: "other" };
}

const TRAILING = /[\s.,;:!?…]+$/u;

/** The status line's label for what the bot said: no leading "is ", sentence case, no trailing punctuation or ellipsis,
 * redacted, and at most STATUS_LABEL_MAX characters, cut at a word. */
export function statusLabel(text: string | undefined): string | undefined {
  if (typeof text !== "string") return undefined;
  let label = redactSecretsInText(text.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim())
    .replace(/^is\s+/i, "").replace(TRAILING, "");
  if (label.length > STATUS_LABEL_MAX) {
    const cut = label.slice(0, STATUS_LABEL_MAX + 1);
    const space = cut.lastIndexOf(" ");
    label = (space > 0 ? cut.slice(0, space) : cut.slice(0, STATUS_LABEL_MAX)).replace(TRAILING, "");
  }
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : undefined;
}

type Started = Extract<RuntimeEvent, { type: "item.started" }>;

export type OwnCall = { kind: "typing"; frame: ProgressEvent } | { kind: "status" } | { kind: "step" };

export function sentEvent(base: Pick<RuntimeEvent, "provider" | "providerInstanceId" | "threadId" | "createdAt" | "turnId">, sent: SentMessage): RuntimeEvent {
  return {
    eventId: newId(), provider: base.provider, providerInstanceId: base.providerInstanceId, threadId: base.threadId, createdAt: base.createdAt,
    turnId: base.turnId, type: "item.completed", itemType: "assistant_text", text: sent.text, sent: true, ...(sent.endTurn ? { endTurn: true as const } : {}),
    ...(sent.privately ? { privately: true as const } : {}),
  };
}

export interface TurnStatusOptions {
  /** Sends a label frame derived later than the call that asked for it. Without it no label is derived. */
  emit?: (frame: ProgressEvent) => void;
  /** The language of the person a thread's derived labels are for. */
  language?: (threadId: string) => string | undefined;
  now?: () => number;
}

interface Derived {
  turnId?: string;
  shownAt: number;
  site?: string;
  pages: Set<string>;
  browser: boolean;
  /** When the bot last set its own label. */
  setAt?: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** Each thread's label for its running turn, and its set_status calls, which no listener sees as a tool call. While the
 * bot sets no label, its tool calls give one (derived-status.ts), changing at most once every LABEL_HOLD_MS. */
export class TurnStatus {
  private readonly labels = new Map<string, { turnId?: string; label: string }>();
  private readonly calls = new Map<string, Set<string>>();
  private readonly derived = new Map<string, Derived>();
  private readonly options: TurnStatusOptions;
  private readonly now: () => number;

  constructor(options: TurnStatusOptions = {}) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  /** True for a set_status call's start, update or end: the bus logs it and delivers nothing. A start that names a
   * status also sets the turn's label and gives the frame that shows it. */
  take(event: RuntimeEvent): { frame?: ProgressEvent; message?: RuntimeEvent } | null {
    if (event.type === "item.started" && event.itemType === "tool") {
      const send = sendCall(event.title, event.input);
      if (send.kind !== "other") {
        this.hold(event);
        return send.kind === "send" ? { message: sentEvent(event, send) } : {};
      }
      const text = statusCallText(event.title, event.input);
      if (text === null) return null;
      this.hold(event);
      const label = statusLabel(text);
      if (!label) return {};
      this.labels.set(event.threadId, { turnId: event.turnId, label });
      const derived = this.derivedFor(event.threadId, event.turnId);
      clearTimeout(derived.timer);
      derived.timer = undefined;
      derived.setAt = this.now();
      return {
        frame: {
          eventId: newId(), provider: event.provider, providerInstanceId: event.providerInstanceId, threadId: event.threadId,
          createdAt: event.createdAt, turnId: event.turnId, type: "turn.progress", activity: "tool", tool: STATUS_TOOL, label,
        },
      };
    }
    if ((event.type === "item.completed" || event.type === "item.updated") && event.itemType === "tool" && event.itemId) {
      const calls = this.calls.get(event.threadId);
      if (!calls?.has(event.itemId)) return null;
      if (event.type === "item.completed") calls.delete(event.itemId);
      return {};
    }
    return null;
  }

  private hold(event: Started): void {
    if (!event.itemId) return;
    let calls = this.calls.get(event.threadId);
    if (!calls) this.calls.set(event.threadId, (calls = new Set()));
    calls.add(event.itemId);
  }

  ownCall(event: ProgressEvent): OwnCall {
    if (event.label !== undefined) return { kind: "step" };
    if (isStatusToolName(event.tool)) return { kind: "status" };
    if (bareName(event.tool) !== SEND_MESSAGE_TOOL) return { kind: "step" };
    return { kind: "typing", frame: {
      eventId: event.eventId, provider: event.provider, providerInstanceId: event.providerInstanceId, threadId: event.threadId,
      createdAt: event.createdAt, turnId: event.turnId, itemId: event.itemId, type: "turn.progress", activity: "tool", tool: SEND_MESSAGE_TOOL,
    } };
  }

  /** A frame of the turn carries the label the bot set last. */
  stamp(event: ProgressEvent): ProgressEvent {
    if (event.label !== undefined) return event;
    const held = this.labels.get(event.threadId);
    if (!held || (held.turnId && event.turnId && held.turnId !== event.turnId)) return event;
    return { ...event, label: held.label };
  }

  /** A tool call starting: its label, when one can be said and the bot's own does not stand. */
  derive(event: Started): void {
    if (!this.options.emit || event.itemType !== "tool") return;
    const held = this.derivedFor(event.threadId, event.turnId);
    const now = this.now();
    if (held.setAt !== undefined && now - held.setAt < MODEL_HOLD_MS) return;
    const found = derivedLabel(event, this.options.language?.(event.threadId), held.site, undefined, { pages: held.pages.size, browser: held.browser });
    if (event.step?.activity === "fetch" && !found?.site && event.itemId) held.pages.add(event.itemId);
    if (found?.site || /browser|navigate|playwright/i.test(event.title ?? "")) held.browser = true;
    if (!found) return;
    if (found.site) held.site = found.site;
    clearTimeout(held.timer);
    held.timer = undefined;
    const show = () => {
      held.timer = undefined;
      if (this.derived.get(event.threadId) !== held || this.labels.get(event.threadId)?.label === found.label) return;
      held.shownAt = this.now();
      this.labels.set(event.threadId, { turnId: event.turnId, label: found.label });
      this.options.emit!({
        eventId: newId(), provider: event.provider, providerInstanceId: event.providerInstanceId, threadId: event.threadId,
        createdAt: new Date(held.shownAt).toISOString(), turnId: event.turnId, type: "turn.progress", activity: "tool", tool: STATUS_TOOL, label: found.label,
      });
    };
    const wait = held.shownAt + LABEL_HOLD_MS - now;
    if (wait <= 0) return show();
    held.timer = setTimeout(show, wait);
    held.timer.unref?.();
  }

  private derivedFor(threadId: string, turnId: string | undefined): Derived {
    let held = this.derived.get(threadId);
    if (!held || (turnId && held.turnId && held.turnId !== turnId)) {
      if (held) clearTimeout(held.timer);
      held = { turnId, shownAt: -Infinity, pages: new Set(), browser: false };
      this.derived.set(threadId, held);
    }
    return held;
  }

  forget(threadId: string): void {
    this.labels.delete(threadId);
    this.calls.delete(threadId);
    clearTimeout(this.derived.get(threadId)?.timer);
    this.derived.delete(threadId);
  }
}
