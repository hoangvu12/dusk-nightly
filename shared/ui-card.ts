import { isRecord, type JsonValue } from "./json.ts";
import { WIDGET_LIMITS } from "./widget.ts";

export const UI_BASIC_CATALOG = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

export const UI_CARD_LIMITS = { bytes: WIDGET_LIMITS.bytes, nodes: WIDGET_LIMITS.nodes, depth: WIDGET_LIMITS.depth, text: WIDGET_LIMITS.text, fallback: WIDGET_LIMITS.fallback };

/** One A2UI v1.0 component as the bot wrote it: `id`, `component` and that component's fields. */
export type UiComponent = { id: string; component: string } & { [field: string]: JsonValue };

export interface UiCard {
  surfaceId: string;
  catalogId?: string;
  components: UiComponent[];
}

/** A UI card row (kind "ui"): the card a bot built with show_ui. `version` starts at 1; a card action names the version it
 * was tapped on. `text` on the message is the card's readable fallback. */
export interface UiCardPayload extends UiCard {
  v: 1;
  version: number;
}

const COMPONENTS = ["Text", "Row", "Column", "Card", "Button"] as const;
type UiComponentName = (typeof COMPONENTS)[number];
const LATER = new Set(["Image", "Icon", "Video", "AudioPlayer", "List", "Tabs", "Modal", "Divider", "TextField", "CheckBox", "ChoicePicker", "Slider", "DateTimeInput"]);
const CAN_USE = "This card can use Text, Row, Column, Card and Button.";
const MESSAGE_KINDS = ["createSurface", "updateComponents", "updateDataModel", "deleteSurface", "callRendererFunction", "agentFunctionResponse"];

export const UI_TEXT_VARIANTS = ["caption", "body"] as const;
export const UI_ROW_JUSTIFY = ["center", "end", "spaceAround", "spaceBetween", "spaceEvenly", "start", "stretch"] as const;
export const UI_ALIGN = ["start", "center", "end", "stretch"] as const;
export const UI_BUTTON_VARIANTS = ["default", "primary", "borderless"] as const;
const LIVE = ["off", "polite", "assertive"];

type Problem = string | undefined;
type Check = (value: unknown) => Problem;

const bound = (value: unknown) => isRecord(value) && ("@path" in value || "@call" in value);

function literalString(value: unknown): Problem {
  if (bound(value)) return "data binding and functions are not supported yet; write the text itself";
  if (typeof value !== "string") return "must be a string";
  return value.length > UI_CARD_LIMITS.text ? `must be at most ${UI_CARD_LIMITS.text} characters` : undefined;
}

const oneOf = (values: readonly string[]): Check => (value) =>
  typeof value === "string" && values.includes(value) ? undefined : `must be one of ${values.join(", ")}; got ${JSON.stringify(value)}`;

const reference: Check = (value) => (typeof value === "string" ? undefined : "must be a component id");

const children: Check = (value) => {
  if (isRecord(value)) return "templates are not supported yet; list the child ids";
  return Array.isArray(value) && value.every((id) => typeof id === "string") ? undefined : "must be a list of component ids";
};

const weight: Check = (value) => (typeof value === "number" && Number.isFinite(value) ? undefined : "must be a number");

function literalValue(value: unknown): boolean {
  if (bound(value)) return false;
  if (Array.isArray(value)) return value.every(literalValue);
  return isRecord(value) ? Object.values(value).every(literalValue) : value === null || ["string", "number", "boolean"].includes(typeof value);
}

const action: Check = (value) => {
  if (isRecord(value) && "functionCall" in value) return "functionCall actions are not supported yet; use {event:{name}}";
  if (!isRecord(value) || !isRecord(value.event) || Object.keys(value).length !== 1) return "must be {event:{name, context?}}";
  const { name, context, userMessage, ...rest } = value.event;
  if (Object.keys(rest).length) return `event has an unknown field "${Object.keys(rest)[0]}"`;
  if (typeof name !== "string" || !name.trim()) return "event.name must be a non-empty string";
  if (userMessage !== undefined) return "event.userMessage is not supported; the button's label is what the person sends";
  if (context !== undefined && (!isRecord(context) || !literalValue(context))) return "event.context must be an object of literal values; paths are not supported yet";
  return undefined;
};

const ACCESSIBILITY: Record<string, Check> = {
  label: literalString,
  description: literalString,
  live: oneOf(LIVE),
  hidden: (value) => (typeof value === "boolean" ? undefined : "must be true or false"),
};

const accessibility: Check = (value) => {
  if (!isRecord(value)) return "must be an object";
  for (const [key, inner] of Object.entries(value)) {
    const problem = ACCESSIBILITY[key] ? ACCESSIBILITY[key](inner) : "is an unknown field";
    if (problem) return `${key} ${problem}`;
  }
  return undefined;
};

const COMMON: Record<string, Check> = {
  "@catalogId": (value) => (value === UI_BASIC_CATALOG ? undefined : `must be ${UI_BASIC_CATALOG}`),
  "@accessibility": accessibility,
  "@metadata": (value) => (isRecord(value) ? undefined : "must be an object"),
  "@checks": () => "checks are not supported yet",
};

const FIELDS: Record<UiComponentName, { required: string[]; fields: Record<string, Check> }> = {
  Text: { required: ["text"], fields: { text: literalString, variant: oneOf(UI_TEXT_VARIANTS), weight } },
  Row: { required: ["children"], fields: { children, justify: oneOf(UI_ROW_JUSTIFY), align: oneOf(UI_ALIGN), weight } },
  Column: { required: ["children"], fields: { children, justify: oneOf(UI_ROW_JUSTIFY), align: oneOf(UI_ALIGN), weight } },
  Card: { required: ["child"], fields: { child: reference, weight } },
  Button: { required: ["child", "action"], fields: { child: reference, variant: oneOf(UI_BUTTON_VARIANTS), action, weight } },
};

export type UiParse<T> = { ok: true; value: T } | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error: error.endsWith(".") ? error : `${error}.` });

function isUiComponentName(name: string): name is UiComponentName {
  return (COMPONENTS as readonly string[]).includes(name);
}

function componentProblem(raw: Record<string, unknown>): Problem {
  const name = raw.component;
  if (name === "Surface") return '"Surface" is made by createSurface; start the tree at a component with id "root"';
  if (typeof name !== "string") return "component must be a component name";
  if (LATER.has(name)) return `"${name}" is not in the UI catalog yet. ${CAN_USE}`;
  if (!isUiComponentName(name)) return `unknown component "${name}". ${CAN_USE}`;
  const spec = FIELDS[name];
  for (const field of spec.required) if (raw[field] === undefined) return `${name} needs ${field}`;
  for (const [field, value] of Object.entries(raw)) {
    if (field === "id" || field === "component") continue;
    const check = spec.fields[field] ?? COMMON[field];
    if (!check) return `unknown field "${field}" for ${name}`;
    const problem = check(value);
    if (problem) return `${field} ${problem}`;
  }
  return undefined;
}

function readComponents(list: unknown, path: string, into: Map<string, UiComponent>): Problem {
  if (!Array.isArray(list) || list.length === 0) return `${path}: must be a non-empty list of components`;
  const seen = new Set<string>();
  for (const [index, raw] of list.entries()) {
    if (!isRecord(raw)) return `${path}[${index}]: must be a component object`;
    if (typeof raw.id !== "string" || !raw.id.trim()) return `${path}[${index}].id: must be a non-empty string`;
    if (seen.has(raw.id)) return `component "${raw.id}" appears twice in ${path}`;
    seen.add(raw.id);
    const problem = componentProblem(raw);
    if (problem) return `component "${raw.id}": ${problem}`;
    into.set(raw.id, raw as UiComponent);
  }
  return undefined;
}

export function uiChildIds(component: UiComponent): string[] {
  if (typeof component.child === "string") return [component.child];
  return Array.isArray(component.children) ? component.children.filter((id): id is string => typeof id === "string") : [];
}

function cyclePath(components: ReadonlyMap<string, UiComponent>): string[] | undefined {
  const done = new Set<string>();
  const stack: string[] = [];
  const visit = (id: string): string[] | undefined => {
    const open = stack.indexOf(id);
    if (open !== -1) return [...stack.slice(open), id];
    if (done.has(id)) return undefined;
    stack.push(id);
    for (const child of uiChildIds(components.get(id)!)) {
      const found = visit(child);
      if (found) return found;
    }
    stack.pop();
    done.add(id);
    return undefined;
  };
  for (const id of components.keys()) {
    const found = visit(id);
    if (found) return found;
  }
  return undefined;
}

function treeProblem(components: ReadonlyMap<string, UiComponent>): Problem {
  if (!components.has("root")) return 'no component has id "root"; the card is drawn from it';
  for (const component of components.values()) {
    for (const child of uiChildIds(component)) {
      if (!components.has(child)) return `component "${component.id}": child "${child}" is not a component in this card.`;
    }
  }
  const cycle = cyclePath(components);
  if (cycle) return `components form a cycle: ${cycle.join(" > ")}.`;
  for (const component of components.values()) {
    if (component.weight === undefined) continue;
    const parents = [...components.values()].filter((parent) => uiChildIds(parent).includes(component.id));
    if (!parents.length || parents.some((parent) => parent.component !== "Row" && parent.component !== "Column")) {
      return `component "${component.id}": weight is only for a direct child of a Row or Column.`;
    }
  }
  const size = new Map<string, number>();
  const depth = new Map<string, number>();
  const measure = (id: string): void => {
    if (size.has(id)) return;
    const kids = uiChildIds(components.get(id)!);
    kids.forEach(measure);
    size.set(id, 1 + kids.reduce((sum, kid) => sum + size.get(kid)!, 0));
    depth.set(id, 1 + Math.max(0, ...kids.map((kid) => depth.get(kid)!)));
  };
  measure("root");
  if (size.get("root")! > UI_CARD_LIMITS.nodes) return `the card draws more than ${UI_CARD_LIMITS.nodes} components; the limit is ${UI_CARD_LIMITS.nodes}.`;
  if (depth.get("root")! > UI_CARD_LIMITS.depth) return `the card nests deeper than ${UI_CARD_LIMITS.depth} levels.`;
  const unlabelled = [...components.values()].find((component) => component.component === "Button" && !uiButtonLabel({ components: [...components.values()] }, component));
  if (unlabelled) return `component "${unlabelled.id}": a Button needs a Text inside it or an @accessibility label.`;
  return undefined;
}

/** Validates the show_ui messages of one new card: A2UI v1.0 createSurface, then any updateComponents for its surface. */
export function parseShowUi(messages: unknown): UiParse<UiCard> {
  const bytes = new TextEncoder().encode(JSON.stringify(messages ?? null)).length;
  if (bytes > UI_CARD_LIMITS.bytes) return fail(`the card is ${bytes} bytes; the limit is ${UI_CARD_LIMITS.bytes}.`);
  if (!Array.isArray(messages) || messages.length === 0) return fail("messages: must be a non-empty list of A2UI v1.0 messages.");
  const components = new Map<string, UiComponent>();
  let surface: Omit<UiCard, "components"> | undefined;
  for (const [index, message] of messages.entries()) {
    const at = `messages[${index}]`;
    if (!isRecord(message)) return fail(`${at}: must be an A2UI message object.`);
    if (message.version !== "1.0") return fail(`${at}.version: must be "1.0".`);
    const kinds = Object.keys(message).filter((key) => key !== "version");
    if (kinds.length !== 1 || !MESSAGE_KINDS.includes(kinds[0]!)) return fail(`${at}: must hold exactly one of ${MESSAGE_KINDS.join(", ")}.`);
    const kind = kinds[0]!;
    const body = message[kind];
    if (!isRecord(body)) return fail(`${at}.${kind}: must be an object.`);
    if (kind === "createSurface") {
      if (surface) return fail(`${at}.createSurface: a card has one createSurface.`);
      const { surfaceId, catalogId, components: inline, dataModel, sendDataModel, metadata, ...rest } = body;
      if (Object.keys(rest).length) return fail(`${at}.createSurface: unknown field "${Object.keys(rest)[0]}".`);
      if (typeof surfaceId !== "string" || !surfaceId.trim()) return fail(`${at}.createSurface.surfaceId: must be a non-empty string.`);
      if (catalogId !== undefined && catalogId !== UI_BASIC_CATALOG) return fail(`${at}.createSurface.catalogId: must be ${UI_BASIC_CATALOG}.`);
      if (dataModel !== undefined || sendDataModel !== undefined) return fail(`${at}.createSurface: card data (dataModel, sendDataModel) is not supported yet; write values into the components.`);
      if (metadata !== undefined && !isRecord(metadata)) return fail(`${at}.createSurface.metadata: must be an object.`);
      surface = { surfaceId, ...(catalogId !== undefined ? { catalogId } : {}) };
      const problem = inline === undefined ? undefined : readComponents(inline, `${at}.createSurface.components`, components);
      if (problem) return fail(problem);
      continue;
    }
    if (!surface) return fail(`${at}: the first message must be createSurface.`);
    if (kind !== "updateComponents") return fail(`${at}.${kind}: is not supported yet.`);
    const { surfaceId, components: list, ...rest } = body;
    if (Object.keys(rest).length) return fail(`${at}.updateComponents: unknown field "${Object.keys(rest)[0]}".`);
    if (surfaceId !== surface.surfaceId) return fail(`${at}.updateComponents.surfaceId: must be "${surface.surfaceId}", the surface createSurface made.`);
    const problem = readComponents(list, `${at}.updateComponents.components`, components);
    if (problem) return fail(problem);
  }
  if (!surface) return fail("messages: the first message must be createSurface.");
  const problem = treeProblem(components);
  if (problem) return fail(problem);
  return { ok: true, value: { ...surface, components: [...components.values()] } };
}

function byId(card: Pick<UiCard, "components">): Map<string, UiComponent> {
  return new Map(card.components.map((component) => [component.id, component]));
}

/** A2UI v1.0 writes a heading as Markdown heading markers (`#` to `#####`) at the start of a Text's text. */
export function uiHeading(text: string): { level?: 1 | 2 | 3 | 4 | 5; text: string } {
  const marked = /^(#{1,5})\s+(.*)$/s.exec(text);
  return marked ? { level: marked[1]!.length as 1 | 2 | 3 | 4 | 5, text: marked[2]! } : { text };
}

function textsUnder(components: ReadonlyMap<string, UiComponent>, id: string): string[] {
  const component = components.get(id);
  if (!component) return [];
  if (component.component === "Text") {
    const text = typeof component.text === "string" ? uiHeading(component.text.trim()).text.trim() : "";
    return text ? [text] : [];
  }
  return uiChildIds(component).flatMap((child) => textsUnder(components, child));
}

function accessibleLabel(component: UiComponent): string | undefined {
  const label = isRecord(component["@accessibility"]) ? component["@accessibility"].label : undefined;
  return typeof label === "string" && label.trim() ? label.trim() : undefined;
}

/** What a Button shows: the Text inside it, or its accessibility label when it shows none. */
export function uiButtonLabel(card: Pick<UiCard, "components">, button: UiComponent): string {
  return textsUnder(byId(card), button.id).join(" ") || accessibleLabel(button) || "";
}

/** The card as plain lines, for clients that cannot draw it and for the bot's history. */
export function uiCardText(card: UiCard): string {
  const text = textsUnder(byId(card), "root").join("\n");
  return text.length <= UI_CARD_LIMITS.fallback ? text : `${text.slice(0, UI_CARD_LIMITS.fallback - 1).trimEnd()}…`;
}

/** A card action: A2UI v1.0's action message body, plus the card (its message id) and the version it was tapped on. The
 * server builds it from the stored card; only the card id, the button id and the version come from the client. */
export interface UiCardAction {
  name: string;
  surfaceId: string;
  sourceComponentId: string;
  timestamp: string;
  context: Record<string, JsonValue>;
  cardId: string;
  version: number;
}

export function uiCardAction(card: UiCardPayload, cardId: string, componentId: string, at: Date): { action: UiCardAction; label: string } | undefined {
  const button = card.components.find((component) => component.id === componentId && component.component === "Button");
  const event = isRecord(button?.action) && isRecord(button.action.event) ? button.action.event : undefined;
  if (!button || !event || typeof event.name !== "string") return undefined;
  return {
    action: {
      name: event.name,
      surfaceId: card.surfaceId,
      sourceComponentId: button.id,
      timestamp: at.toISOString(),
      context: isRecord(event.context) ? event.context as Record<string, JsonValue> : {},
      cardId,
      version: card.version,
    },
    label: uiButtonLabel(card, button),
  };
}
