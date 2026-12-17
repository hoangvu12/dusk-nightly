import { isRecord, type JsonValue } from "../shared/json.ts";
import { parseShowUi, uiCardAction, uiCardText, type UiCardAction, type UiComponent } from "../shared/ui-card.ts";
import type { AgentCardStore } from "./chat-widgets.ts";
import { isSecretName, mask, redactSecretsInText } from "./redact.ts";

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
  | { ok: true; messageId: string; version: number; masked?: true }
  | { ok: false; status: 400 | 409; error: string };

export function createUiCard(args: {
  store: Pick<AgentCardStore, "groupByThread" | "appendMessage">;
  threadId: string;
  messages: unknown;
  authored?(messageId: string): void;
}): UiCardResult {
  if (args.store.groupByThread(args.threadId)) return { ok: false, status: 409, error: ROOM_REFUSAL };
  const parsed = parseShowUi(args.messages);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
  const { dataModel, ...shown } = parsed.value;
  const card = { ...shown, components: shown.components.map(redactComponent), ...(dataModel !== undefined ? { dataModel: redact(dataModel, true) } : {}) };
  const message = args.store.appendMessage(args.threadId, { role: "bot", kind: "ui", text: uiCardText(card) || "[UI card]", ui: { v: 1, version: 1, ...card } });
  args.authored?.(message.id);
  return { ok: true, messageId: message.id, version: 1, ...(JSON.stringify(card) !== JSON.stringify(parsed.value) ? { masked: true as const } : {}) };
}

export type UiCardTap =
  | { ok: true; messageId: string; text: string; action: UiCardAction }
  | { ok: false; status: 400 | 404 | 409; error: string };

const BAD_TAP = "uiAction must be {messageId, componentId, version, scope?}.";

export function prepareUiCardTap(store: Pick<AgentCardStore, "messagesFor">, threadId: string, uiAction: unknown): UiCardTap {
  if (!isRecord(uiAction)) return { ok: false, status: 400, error: BAD_TAP };
  const { messageId, componentId, version, scope, ...rest } = uiAction;
  if (Object.keys(rest).length || typeof messageId !== "string" || !/^[\w-]+$/.test(messageId) ||
      typeof componentId !== "string" || typeof version !== "number" || !Number.isSafeInteger(version) ||
      (scope !== undefined && (typeof scope !== "string" || !scope.startsWith("/")))) {
    return { ok: false, status: 400, error: BAD_TAP };
  }
  const card = store.messagesFor(threadId).find((message) => message.id === messageId && message.kind === "ui")?.ui;
  if (!card) return { ok: false, status: 404, error: "That card is not in this conversation." };
  if (version !== card.version) return { ok: false, status: 409, error: "This card changed. Check it and tap again." };
  const tapped = uiCardAction(card, { cardId: messageId, componentId, ...(scope !== undefined ? { scope } : {}) }, new Date());
  if (!tapped) return { ok: false, status: 404, error: "That button is not on this card." };
  return { ok: true, messageId, text: tapped.label, action: tapped.action };
}
