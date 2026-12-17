import { isRecord, type JsonValue } from "../shared/json.ts";
import { parseShowUi, parseUiUpdate, uiCardAction, uiCardText, uiInputWrite, UI_CARD_LIMITS, type UiCard, type UiCardAction, type UiCardPayload, type UiComponent } from "../shared/ui-card.ts";
import type { AgentCardStore } from "./chat-widgets.ts";
import { isSecretName, mask, redactSecretsInText } from "./redact.ts";
import { conversationLanguage, serverLine } from "./server-lines.ts";
import type { Message } from "./store.ts";

const ROOM_REFUSAL = "UI cards are not available in rooms. Answer in text.";
const STRUCTURE = new Set(["id", "component", "child", "children"]);

function redact(value: JsonValue, botKeys: boolean): JsonValue {
  if (typeof value === "string") return redactSecretsInText(value);
  if (Array.isArray(value)) return value.map((item) => redact(item, botKeys));
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [
    key,
    botKeys && typeof inner === "string" && isSecretName(key) ? mask(inner) : redact(inner, botKeys || key === "context"),
  ]));
}

function redactComponent(component: UiComponent): UiComponent {
  return Object.fromEntries(Object.entries(component).map(([key, value]) => [key, STRUCTURE.has(key) ? value : redact(value, false)])) as UiComponent;
}

export type UiCardResult =
  | { ok: true; messageId: string; version: number; masked?: true; deleted?: true }
  | { ok: false; status: 400 | 404 | 409; error: string };

const NO_SUCH_CARD = "No UI card with that card_id in this conversation.";

function stored(card: UiCard, version: number, done: boolean, threadId: string): { text: string; ui: UiCardPayload; masked: boolean } {
  const { dataModel, ...shown } = card;
  const scrubbed = { ...shown, components: shown.components.map(redactComponent), ...(dataModel !== undefined ? { dataModel: redact(dataModel, true) } : {}) };
  return {
    text: uiCardText(scrubbed) || serverLine(conversationLanguage(threadId), "server.uiCard.fallback"),
    ui: { v: 1, version, ...scrubbed, ...(done ? { done: true as const } : {}) },
    masked: JSON.stringify(scrubbed) !== JSON.stringify(card),
  };
}

export function showUiCard(args: {
  store: Pick<AgentCardStore, "groupByThread" | "appendMessage" | "messagesFor" | "patchMessage">;
  threadId: string;
  input: Record<string, unknown>;
  authored?(messageId: string): void;
}): UiCardResult {
  const { store, threadId, input } = args;
  if (store.groupByThread(threadId)) return { ok: false, status: 409, error: ROOM_REFUSAL };
  if (input.done !== undefined && typeof input.done !== "boolean") return { ok: false, status: 400, error: "done: must be true or false." };
  if (input.card_id !== undefined && typeof input.card_id !== "string") return { ok: false, status: 400, error: "card_id: must be the card id show_ui returned." };
  const done = input.done === true;
  if (input.card_id === undefined) {
    const parsed = parseShowUi(input.messages);
    if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
    const card = stored(parsed.value, 1, done, threadId);
    const message = store.appendMessage(threadId, { role: "bot", kind: "ui", text: card.text, ui: card.ui });
    args.authored?.(message.id);
    return { ok: true, messageId: message.id, version: 1, ...(card.masked ? { masked: true as const } : {}) };
  }
  const existing = store.messagesFor(threadId).find((message) => message.id === input.card_id && message.kind === "ui")?.ui;
  if (!existing || existing.deleted) return { ok: false, status: 404, error: NO_SUCH_CARD };
  const parsed = parseUiUpdate(existing, input.messages);
  const deleting = parsed.ok && parsed.value === "deleted";
  if (existing.done && !deleting) return { ok: false, status: 409, error: "That card is done and can no longer change. Show a new card with show_ui." };
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
  if (parsed.value === "deleted") {
    if (done) return { ok: false, status: 400, error: "deleteSurface removes the card; send it without done." };
    const version = existing.version + 1;
    store.patchMessage(threadId, input.card_id, { text: "", ui: { v: 1, version, surfaceId: existing.surfaceId, components: [], deleted: true } });
    return { ok: true, messageId: input.card_id, version, deleted: true };
  }
  if (!done && Array.isArray(input.messages) && input.messages.length === 0) {
    return { ok: false, status: 400, error: "messages: send updateComponents to change the card, done:true to finish it, or deleteSurface to remove it." };
  }
  const version = existing.version + 1;
  const card = stored(parsed.value, version, done, threadId);
  const patched = store.patchMessage(threadId, input.card_id, { text: card.text, ui: card.ui });
  if (!patched) return { ok: false, status: 404, error: NO_SUCH_CARD };
  args.authored?.(patched.id);
  return { ok: true, messageId: patched.id, version, ...(card.masked ? { masked: true as const } : {}) };
}

export type UiCardTap =
  | { ok: true; messageId: string; text: string; action: UiCardAction }
  | { ok: false; status: 400 | 404 | 409; error: string; latest?: Message };

const BAD_TAP = "uiAction must be {messageId, componentId, version, scope?}.";

export function prepareUiCardTap(store: Pick<AgentCardStore, "messagesFor">, threadId: string, uiAction: unknown): UiCardTap {
  if (!isRecord(uiAction)) return { ok: false, status: 400, error: BAD_TAP };
  const { messageId, componentId, version, scope, ...rest } = uiAction;
  if (Object.keys(rest).length || typeof messageId !== "string" || !/^[\w-]+$/.test(messageId) ||
      typeof componentId !== "string" || typeof version !== "number" || !Number.isSafeInteger(version) ||
      (scope !== undefined && (typeof scope !== "string" || !scope.startsWith("/")))) {
    return { ok: false, status: 400, error: BAD_TAP };
  }
  const latest = store.messagesFor(threadId).find((message) => message.id === messageId && message.kind === "ui");
  const card = latest?.ui;
  if (!card || card.deleted) return { ok: false, status: 404, error: "That card is not in this conversation." };
  if (version !== card.version) return { ok: false, status: 409, error: "This card changed. Check it and tap again.", latest };
  if (card.done) return { ok: false, status: 409, error: "This card is done." };
  const tapped = uiCardAction(card, { cardId: messageId, componentId, ...(scope !== undefined ? { scope } : {}) }, new Date());
  if (!tapped) return { ok: false, status: 404, error: "That button is not on this card." };
  return { ok: true, messageId, text: tapped.label, action: tapped.action };
}

export type UiInputWrite = { ok: true } | { ok: false; status: 400 | 404 | 409; error: string; latest?: Message };

const BAD_INPUT = "uiInput must be {messageId, componentId, version, scope?, value}.";

export function writeUiCardInput(store: Pick<AgentCardStore, "messagesFor" | "patchMessage">, threadId: string, uiInput: unknown): UiInputWrite {
  if (!isRecord(uiInput)) return { ok: false, status: 400, error: BAD_INPUT };
  const { messageId, componentId, version, scope, value, ...rest } = uiInput;
  if (Object.keys(rest).length || typeof messageId !== "string" || typeof componentId !== "string" || typeof version !== "number" ||
      !("value" in uiInput) || (scope !== undefined && (typeof scope !== "string" || !scope.startsWith("/")))) {
    return { ok: false, status: 400, error: BAD_INPUT };
  }
  const latest = store.messagesFor(threadId).find((message) => message.id === messageId && message.kind === "ui");
  const card = latest?.ui;
  if (!card || card.deleted) return { ok: false, status: 404, error: "That card is not in this conversation." };
  if (version !== card.version) return { ok: false, status: 409, error: "This card changed. Check it and enter that again.", latest };
  if (card.done) return { ok: false, status: 409, error: "This card is done." };
  const written = uiInputWrite(card, { componentId, value, ...(scope !== undefined ? { scope } : {}) });
  if (!written.ok) return { ok: false, status: 400, error: written.error };
  const ui = { ...card, dataModel: written.value };
  if (new TextEncoder().encode(JSON.stringify(ui)).length > UI_CARD_LIMITS.bytes) return { ok: false, status: 400, error: "This card cannot hold any more. Shorten what you entered." };
  store.patchMessage(threadId, messageId, { ui });
  return { ok: true };
}
