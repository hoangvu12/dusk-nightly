import { isRecord, type JsonObject, type JsonValue } from "./json.ts";
import { UI_CATALOGS, UI_DUSK_CATALOG, uiBoundProblem, uiEvaluate, uiPointerProblem, uiPressCallProblem, uiText, uiTruthy } from "./ui-card-functions.ts";
import { UI_ICON_NAMES } from "./ui-icons.ts";
import { WIDGET_LIMITS } from "./widget.ts";

export const UI_CARD_LIMITS = {
  bytes: WIDGET_LIMITS.bytes, nodes: WIDGET_LIMITS.nodes, depth: WIDGET_LIMITS.depth, text: WIDGET_LIMITS.text, fallback: WIDGET_LIMITS.fallback, label: WIDGET_LIMITS.label,
};

/** One A2UI v1.0 component as the bot wrote it: `id`, `component` and that component's fields. */
export type UiComponent = { id: string; component: string } & { [field: string]: JsonValue };

/** `dataModel` is the card data components read by path; `sendDataModel` puts all of it on every card action. */
export interface UiCard {
  surfaceId: string;
  catalogId?: string;
  components: UiComponent[];
  dataModel?: JsonValue;
  sendDataModel?: true;
}

/** A UI card row (kind "ui"): the card a bot built with show_ui. `version` starts at 1 and goes up with every update; a
 * card action names the version it was tapped on. A `done` card is read-only; a `deleted` one is gone from the chat.
 * `text` on the message is the card's readable fallback. */
export interface UiCardPayload extends UiCard {
  v: 1;
  version: number;
  done?: true;
  deleted?: true;
}

const BASIC_COMPONENTS = [
  "Text", "Image", "Icon", "Video", "AudioPlayer", "Row", "Column", "List", "Card", "Tabs", "Divider", "Modal", "Button",
  "TextField", "CheckBox", "ChoicePicker", "Slider", "DateTimeInput",
] as const;
const DUSK_COMPONENTS = ["Badge", "Progress", "Markdown", "CodeBlock", "Table", "Chart", "Carousel", "NumberStepper"] as const;
type UiComponentName = (typeof BASIC_COMPONENTS)[number] | (typeof DUSK_COMPONENTS)[number];
const CAN_USE = `This card can use ${BASIC_COMPONENTS.join(", ")}, and from dusk's catalog ${DUSK_COMPONENTS.slice(0, -1).join(", ")} and ${DUSK_COMPONENTS.at(-1)}.`;
export const UI_INPUTS: ReadonlySet<string> = new Set(["TextField", "CheckBox", "ChoicePicker", "Slider", "DateTimeInput", "NumberStepper"]);
const MESSAGE_KINDS = ["createSurface", "updateComponents", "updateDataModel", "deleteSurface", "callRendererFunction", "agentFunctionResponse"];

export const UI_TEXT_VARIANTS = ["caption", "body"] as const;
export const UI_ROW_JUSTIFY = ["center", "end", "spaceAround", "spaceBetween", "spaceEvenly", "start", "stretch"] as const;
export const UI_ALIGN = ["start", "center", "end", "stretch"] as const;
export const UI_BUTTON_VARIANTS = ["default", "primary", "borderless"] as const;
export const UI_TEXT_FIELD_VARIANTS = ["shortText", "longText", "number"] as const;
export const UI_CHOICE_VARIANTS = ["mutuallyExclusive", "multipleSelection"] as const;
export const UI_CHOICE_STYLES = ["checkbox", "chips"] as const;
export const UI_IMAGE_FIT = ["contain", "cover", "fill", "none", "scaleDown"] as const;
export const UI_IMAGE_VARIANTS = ["icon", "avatar", "smallFeature", "mediumFeature", "largeFeature", "header"] as const;
export const UI_BADGE_COLORS = ["secondary", "success", "warning", "danger", "info"] as const;
export const UI_BADGE_VARIANTS = ["soft", "outline", "solid", "dot"] as const;
export const UI_BADGE_SIZES = ["sm", "md", "lg"] as const;
export const UI_LIST_DIRECTIONS = ["vertical", "horizontal"] as const;
export const UI_TABLE_ALIGN = ["start", "center", "end"] as const;
export const UI_CHART_TYPES = ["bar", "line", "area", "pie"] as const;
const UI_TABLE_COLUMNS = 8;
const UI_CHART_SERIES = 4;
const LIVE = ["off", "polite", "assertive"];

type Problem = string | undefined;
type Check = (value: unknown, catalog?: string) => Problem;

const bound = (value: unknown) => isRecord(value) && ("@path" in value || "@call" in value);

function literalString(value: unknown): Problem {
  if (bound(value)) return "data binding and functions are not supported here; write the text itself";
  if (typeof value !== "string") return "must be a string";
  return value.length > UI_CARD_LIMITS.text ? `must be at most ${UI_CARD_LIMITS.text} characters` : undefined;
}

const dynamicString: Check = (value, catalog) => (bound(value) ? uiBoundProblem(value as Record<string, unknown>, catalog) : literalString(value));

const oneOf = (values: readonly string[]): Check => (value) =>
  typeof value === "string" && values.includes(value) ? undefined : `must be one of ${values.join(", ")}; got ${JSON.stringify(value)}`;

const reference: Check = (value) => (typeof value === "string" ? undefined : "must be a component id");

const children: Check = (value) => {
  if (isRecord(value)) {
    const { componentId, path, ...rest } = value;
    return Object.keys(rest).length || typeof componentId !== "string" || typeof path !== "string"
      ? "must be a list of component ids or a template {componentId, path}" : undefined;
  }
  return Array.isArray(value) && value.every((id) => typeof id === "string") ? undefined : "must be a list of component ids or a template {componentId, path}";
};

const tabs: Check = (value, catalog) => {
  if (!Array.isArray(value) || value.length === 0) return "must be a non-empty list of {title, child}";
  for (const [index, tab] of value.entries()) {
    if (!isRecord(tab)) return `[${index}] must be {title, child}`;
    const unknown = Object.keys(tab).find((key) => key !== "title" && key !== "child");
    if (unknown) return `[${index}] has an unknown field "${unknown}"`;
    if (tab.title === undefined || tab.child === undefined) return `[${index}] needs title and child`;
    const title = dynamicString(tab.title, catalog);
    if (title) return `[${index}].title ${title}`;
    if (typeof tab.child !== "string") return `[${index}].child must be a component id`;
  }
  return undefined;
};

const weight: Check = (value) => (typeof value === "number" && Number.isFinite(value) ? undefined : "must be a number");
const number = weight;
const flag: Check = (value) => (typeof value === "boolean" ? undefined : "must be true or false");
const positive: Check = (value) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? undefined : "must be a number above 0");
const wholeCount: Check = (value) => (typeof value === "number" && Number.isInteger(value) && value >= 1 ? undefined : "must be a whole number from 1");

const inputValue: Check = (value) =>
  isRecord(value) && typeof value["@path"] === "string" && Object.keys(value).length === 1
    ? undefined
    : 'must be a data binding {"@path": "/where/it/goes"}, so what the person enters is kept in card data';

const textFieldVariant: Check = (value) =>
  value === "obscured" ? "obscured is not supported: a card stays in the chat, so never ask for a password or key in one" : oneOf(UI_TEXT_FIELD_VARIANTS)(value);

const options: Check = (value, catalog) => {
  if (!Array.isArray(value) || value.length === 0) return "must be a non-empty list of {label, value}";
  const seen = new Set<string>();
  for (const option of value) {
    if (!isRecord(option) || Object.keys(option).some((key) => key !== "label" && key !== "value")) return "must be a list of {label, value}";
    if (typeof option.value !== "string" || !option.value) return "value must be a non-empty string";
    if (seen.has(option.value)) return `has the value ${JSON.stringify(option.value)} twice`;
    seen.add(option.value);
    const problem = dynamicString(option.label, catalog);
    if (problem) return `label ${problem}`;
  }
  return undefined;
};

const httpsUrl: Check = (value) => literalString(value) ?? (/^https:\/\/[^\s]+$/i.test(value as string) ? undefined : "must be an https:// address");

const longString = (max: number): Check => (value) => {
  if (bound(value)) return "data binding and functions are not supported here; write the text itself";
  if (typeof value !== "string") return "must be a string";
  return value.length > max ? `must be at most ${max} characters` : undefined;
};

const iconName: Check = (value) => {
  if (isRecord(value) && "svgPath" in value) return "svgPath is not supported; use a lucide name";
  if (bound(value)) return "data binding is not supported here; write the icon name";
  return typeof value === "string" && UI_ICON_NAMES.includes(value)
    ? undefined
    : `${JSON.stringify(value)} is not an icon this card can draw; use a lucide name: ${UI_ICON_NAMES.join(", ")}`;
};

const fraction: Check = (value) =>
  typeof value === "number" && value >= 0 && value <= 1 ? undefined : `must be a number from 0 to 1; got ${JSON.stringify(value)}`;

function dynamicValue(value: unknown, catalog: string | undefined): Problem {
  if (bound(value)) return uiBoundProblem(value as Record<string, unknown>, catalog);
  if (isRecord(value) && Object.keys(value).some((key) => key.startsWith("@"))) return "keys starting with @ are only @path and @call";
  return literalValue(value) ? undefined : "must be a literal value, a data binding or a function call";
}

function literalValue(value: unknown): boolean {
  if (bound(value)) return false;
  if (Array.isArray(value)) return value.every(literalValue);
  return isRecord(value) ? Object.values(value).every(literalValue) : value === null || ["string", "number", "boolean"].includes(typeof value);
}

const action: Check = (value, catalog) => {
  if (isRecord(value) && "functionCall" in value && Object.keys(value).length === 1) return uiPressCallProblem(value.functionCall, catalog);
  if (!isRecord(value) || !isRecord(value.event) || Object.keys(value).length !== 1) return "must be {event:{name, context?}} or {functionCall:{\"@call\": \"openUrl\", args:{url}}}";
  const { name, context, userMessage, ...rest } = value.event;
  if (Object.keys(rest).length) return `event has an unknown field "${Object.keys(rest)[0]}"`;
  if (typeof name !== "string" || !name.trim()) return "event.name must be a non-empty string";
  if (userMessage !== undefined) return "event.userMessage is not supported; the button's label is what the person sends";
  if (context === undefined) return undefined;
  if (!isRecord(context)) return "event.context must be an object";
  for (const [key, inner] of Object.entries(context)) {
    const problem = dynamicValue(inner, catalog);
    if (problem) return `event.context.${key} ${problem}`;
  }
  return undefined;
};

const rowList: Check = (value, catalog) => {
  if (bound(value)) return uiBoundProblem(value as Record<string, unknown>, catalog);
  return Array.isArray(value) && value.every((row) => isRecord(row) && literalValue(row)) ? undefined : "must be a list of row objects or a data binding";
};

const fieldName = (value: unknown) => typeof value === "string" && value.length > 0;
const optionalLabel = (value: unknown) => value === undefined || literalString(value) === undefined;

const listOf = (max: number, item: (value: Record<string, unknown>) => boolean, problem: (index: number) => string, empty: string): Check => (value) => {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return empty;
  const bad = value.findIndex((entry) => !isRecord(entry) || !item(entry));
  return bad === -1 ? undefined : problem(bad);
};

const columns = listOf(
  UI_TABLE_COLUMNS,
  ({ header, field: key, align, ...rest }) => !Object.keys(rest).length && literalString(header) === undefined && fieldName(key) && (align === undefined || oneOf(UI_TABLE_ALIGN)(align) === undefined),
  (index) => `item ${index} needs a header and a field, and align may be start, center or end`,
  `must be a list of 1 to ${UI_TABLE_COLUMNS} columns`,
);

const series = listOf(
  UI_CHART_SERIES,
  ({ field: key, label: name, ...rest }) => !Object.keys(rest).length && fieldName(key) && optionalLabel(name),
  (index) => `item ${index} must be {field, label?}`,
  `must be a list of 1 to ${UI_CHART_SERIES} series, each {field, label?}`,
);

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

const checks: Check = (value, catalog) => {
  if (!Array.isArray(value) || value.length === 0) return "must be a non-empty list of {condition, message?}";
  for (const [index, rule] of value.entries()) {
    if (!isRecord(rule) || Object.keys(rule).some((key) => key !== "condition" && key !== "message")) return `[${index}] must be {condition, message?}`;
    const condition = bound(rule.condition) ? uiBoundProblem(rule.condition as Record<string, unknown>, catalog) : "must be a data binding or a function call";
    if (condition) return `[${index}].condition ${condition}`;
    const message = rule.message === undefined ? undefined : literalString(rule.message);
    if (message) return `[${index}].message ${message}`;
  }
  return undefined;
};

const COMMON: Record<string, Check> = {
  "@catalogId": (value) => (typeof value === "string" && UI_CATALOGS.includes(value) ? undefined : `must be ${UI_CATALOGS.join(" or ")}`),
  "@accessibility": accessibility,
  "@metadata": (value) => (isRecord(value) ? undefined : "must be an object"),
  "@checks": () => "is only for a Button for now; put the checks on the Button that sends what the person entered",
};

const FIELDS: Record<UiComponentName, { required: string[]; fields: Record<string, Check>; whole?: (component: Record<string, unknown>) => Problem }> = {
  Text: { required: ["text"], fields: { text: dynamicString, variant: oneOf(UI_TEXT_VARIANTS), weight } },
  Row: { required: ["children"], fields: { children, justify: oneOf(UI_ROW_JUSTIFY), align: oneOf(UI_ALIGN), weight } },
  Column: { required: ["children"], fields: { children, justify: oneOf(UI_ROW_JUSTIFY), align: oneOf(UI_ALIGN), weight } },
  Card: { required: ["child"], fields: { child: reference, weight } },
  Button: { required: ["child", "action"], fields: { child: reference, variant: oneOf(UI_BUTTON_VARIANTS), action, "@checks": checks, weight } },
  List: { required: ["children"], fields: { children, direction: oneOf(UI_LIST_DIRECTIONS), align: oneOf(UI_ALIGN), weight } },
  Tabs: { required: ["tabs"], fields: { tabs, weight } },
  Modal: { required: ["trigger", "content"], fields: { trigger: reference, content: reference, weight } },
  Carousel: { required: ["children"], fields: { children, weight } },
  Image: { required: ["url"], fields: { url: httpsUrl, description: literalString, fit: oneOf(UI_IMAGE_FIT), variant: oneOf(UI_IMAGE_VARIANTS), weight } },
  Icon: { required: ["name"], fields: { name: iconName, weight } },
  Video: { required: ["url"], fields: { url: httpsUrl, posterUrl: httpsUrl, weight } },
  AudioPlayer: { required: ["url"], fields: { url: httpsUrl, description: literalString, weight } },
  Divider: { required: [], fields: { axis: oneOf(["horizontal", "vertical"]), weight } },
  Badge: { required: ["text"], fields: { text: literalString, color: oneOf(UI_BADGE_COLORS), variant: oneOf(UI_BADGE_VARIANTS), size: oneOf(UI_BADGE_SIZES), weight } },
  Progress: { required: ["value"], fields: { value: fraction, label: literalString, weight } },
  Markdown: { required: ["text"], fields: { text: longString(UI_CARD_LIMITS.bytes), weight } },
  CodeBlock: { required: ["code"], fields: { code: longString(UI_CARD_LIMITS.bytes), language: literalString, weight } },
  Table: { required: ["columns", "rows"], fields: { columns, rows: rowList, emptyTitle: dynamicString, emptyText: dynamicString, weight } },
  Chart: {
    required: ["type", "data", "xField", "series"],
    fields: { type: oneOf(UI_CHART_TYPES), data: rowList, xField: (value) => (fieldName(value) ? undefined : "must be the name of a field in each row"), series, title: dynamicString, weight },
    whole: (chart) => (chart.type === "pie" && Array.isArray(chart.series) && chart.series.length > 1 ? "a pie Chart has one series" : undefined),
  },
  TextField: { required: ["label", "value"], fields: { label: dynamicString, value: inputValue, placeholder: dynamicString, variant: textFieldVariant, weight } },
  CheckBox: { required: ["label", "value"], fields: { label: dynamicString, value: inputValue, weight } },
  ChoicePicker: {
    required: ["options", "value"],
    fields: { label: dynamicString, variant: oneOf(UI_CHOICE_VARIANTS), options, value: inputValue, displayStyle: oneOf(UI_CHOICE_STYLES), filterable: () => "is not supported yet", weight },
  },
  Slider: { required: ["value", "max"], fields: { label: dynamicString, min: number, max: number, value: inputValue, steps: wholeCount, weight } },
  DateTimeInput: { required: ["value"], fields: { label: dynamicString, value: inputValue, enableDate: flag, enableTime: flag, min: dynamicString, max: dynamicString, weight } },
  NumberStepper: { required: ["value"], fields: { label: dynamicString, value: inputValue, min: number, max: number, step: positive, weight } },
};

export type UiParse<T> = { ok: true; value: T } | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error: error.endsWith(".") ? error : `${error}.` });

function isUiComponentName(name: string): name is UiComponentName {
  return Object.hasOwn(FIELDS, name);
}

/** Where a component is drawn: `path` is the JSON Pointer of the template item it is drawn for ("" outside any template)
 * and `index` that item's place in its array. Relative paths and @index resolve against it. */
export interface UiScope {
  path: string;
  index?: number;
}

export const UI_ROOT_SCOPE: UiScope = { path: "" };

const isRelative = (path: string) => !path.startsWith("/") && path !== "" && path !== ".";

function keysOf(path: string, scope: UiScope): string[] {
  const absolute = path.startsWith("/") ? path : `${scope.path}/${path === "." ? "" : path}`;
  return absolute.split("/").filter(Boolean).map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function uiPointer(path: string, scope: UiScope = UI_ROOT_SCOPE): string {
  return keysOf(path, scope).map((key) => `/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");
}

function readAt(data: JsonValue | undefined, keys: readonly string[]): JsonValue | undefined {
  let at = data;
  for (const key of keys) {
    if (Array.isArray(at) && /^\d+$/.test(key)) at = at[Number(key)];
    else if (isRecord(at) && Object.hasOwn(at, key)) at = at[key];
    else return undefined;
  }
  return at;
}

function uiRead(data: JsonValue | undefined, path: string, scope: UiScope = UI_ROOT_SCOPE): JsonValue | undefined {
  return readAt(data, keysOf(path, scope));
}

function writeAt(data: JsonValue | undefined, keys: readonly string[], value: JsonValue | undefined): JsonValue | undefined {
  const [key, ...rest] = keys;
  if (key === undefined) return value;
  if (Array.isArray(data) && /^\d+$/.test(key)) {
    const index = Number(key);
    const next = writeAt(data[index], rest, value);
    const copy = [...data];
    if (next === undefined) copy.splice(index, 1);
    else copy[index] = next;
    return copy;
  }
  const object: JsonObject = isRecord(data) ? { ...data } : {};
  const next = writeAt(isRecord(data) && Object.hasOwn(data, key) ? data[key] : undefined, rest, value);
  if (next === undefined) delete object[key];
  else Object.defineProperty(object, key, { value: next, enumerable: true, writable: true, configurable: true });
  return object;
}

function updateDataModel(data: JsonValue | undefined, path: string, valueOrRemove: JsonValue): JsonValue {
  return writeAt(data, keysOf(path, UI_ROOT_SCOPE), valueOrRemove === null ? undefined : valueOrRemove) ?? {};
}

export function uiValue(value: JsonValue | undefined, scope: UiScope, data: JsonValue | undefined): JsonValue | undefined {
  if (!isRecord(value)) return value;
  if (typeof value["@path"] === "string") return uiRead(data, value["@path"], scope);
  if (typeof value["@call"] === "string") return uiEvaluate(value, { value: (inner) => uiValue(inner, scope, data), ...(scope.index !== undefined ? { index: scope.index } : {}) });
  return value;
}

export function uiString(value: JsonValue | undefined, scope: UiScope, data: JsonValue | undefined): string {
  return uiText(uiValue(value, scope, data));
}

export function uiChildIds(component: UiComponent): string[] {
  if (typeof component.child === "string") return [component.child];
  if (component.component === "Modal") return [component.trigger, component.content].filter((id): id is string => typeof id === "string");
  if (Array.isArray(component.tabs)) return component.tabs.flatMap((tab) => (isRecord(tab) && typeof tab.child === "string" ? [tab.child] : []));
  const { children } = component;
  if (isRecord(children)) return typeof children.componentId === "string" ? [children.componentId] : [];
  return Array.isArray(children) ? children.filter((id): id is string => typeof id === "string") : [];
}

export interface UiPlace {
  id: string;
  scope: UiScope;
}

export function uiChildren(component: UiComponent, scope: UiScope, data: JsonValue | undefined): UiPlace[] {
  const { children } = component;
  if (isRecord(children) && typeof children.componentId === "string" && typeof children.path === "string") {
    const id = children.componentId;
    const items = uiRead(data, children.path, scope);
    const at = uiPointer(children.path, scope);
    return Array.isArray(items) ? items.map((_, index) => ({ id, scope: { path: `${at}/${index}`, index } })) : [];
  }
  return uiChildIds(component).map((id) => ({ id, scope }));
}

function byId(card: Pick<UiCard, "components">): Map<string, UiComponent> {
  return new Map(card.components.map((component) => [component.id, component]));
}

type CardData = Pick<UiCard, "components" | "dataModel">;

function* uiDrawn(card: CardData, from: UiPlace = { id: "root", scope: UI_ROOT_SCOPE }): Generator<UiPlace & { component: UiComponent; depth: number }> {
  const components = byId(card);
  function* visit(place: UiPlace, depth: number): Generator<UiPlace & { component: UiComponent; depth: number }> {
    const component = components.get(place.id);
    if (!component) return;
    yield { ...place, component, depth };
    for (const child of uiChildren(component, place.scope, card.dataModel)) yield* visit(child, depth + 1);
  }
  yield* visit(from, 1);
}

function bindingsOf(component: Record<string, unknown>): Array<{ field: string; path?: string }> {
  const found: Array<{ field: string; path?: string }> = [];
  const scan = (value: unknown, field: string): void => {
    if (isRecord(value) && typeof value["@path"] === "string") {
      found.push({ field, path: value["@path"] });
    } else if (isRecord(value) && value["@call"] === "@index") {
      found.push({ field });
    } else if (Array.isArray(value)) {
      value.forEach((inner) => scan(inner, field));
    } else if (isRecord(value)) {
      for (const [key, inner] of Object.entries(value)) scan(inner, `${field}.${key}`);
    }
  };
  for (const [field, value] of Object.entries(component)) {
    if (field === "children" && isRecord(value) && typeof value.path === "string") found.push({ field, path: value.path });
    else if (field !== "id" && field !== "component" && field !== "@metadata") scan(value, field);
  }
  return found;
}

function inputProblem(raw: Record<string, unknown>, name: string): Problem {
  if (raw.label === undefined && !uiAccessibleLabel(raw as UiComponent)) return `a ${name} needs a label or an @accessibility label`;
  if (name === "DateTimeInput" && raw.enableDate !== true && raw.enableTime !== true) return "a DateTimeInput needs enableDate, enableTime or both";
  const { max } = raw;
  const min = name === "Slider" ? raw.min ?? 0 : raw.min;
  if (typeof min === "number" && typeof max === "number" && max <= min) return "max must be more than min";
  return undefined;
}

function componentProblem(raw: Record<string, unknown>, surfaceCatalog: string | undefined): Problem {
  const name = raw.component;
  if (name === "Surface") return '"Surface" is made by createSurface; start the tree at a component with id "root"';
  if (typeof name !== "string") return "component must be a component name";
  if (!isUiComponentName(name)) return `unknown component "${name}". ${CAN_USE}`;
  if ((DUSK_COMPONENTS as readonly string[]).includes(name) && (raw["@catalogId"] ?? surfaceCatalog) !== UI_DUSK_CATALOG) {
    return `"${name}" is in dusk's catalog; set catalogId on createSurface, or @catalogId on this component, to ${UI_DUSK_CATALOG}`;
  }
  const spec = FIELDS[name];
  for (const field of spec.required) if (raw[field] === undefined) return `${name} needs ${field}`;
  for (const [field, value] of Object.entries(raw)) {
    if (field === "id" || field === "component") continue;
    const check = spec.fields[field] ?? COMMON[field];
    if (!check) return `unknown field "${field}" for ${name}`;
    const problem = check(value, surfaceCatalog);
    if (problem) return `${field}${problem.startsWith("[") ? "" : " "}${problem}`;
  }
  const whole = spec.whole?.(raw);
  if (whole) return whole;
  const input = UI_INPUTS.has(name) ? inputProblem(raw, name) : undefined;
  if (input) return input;
  for (const { field, path } of bindingsOf(raw)) {
    const problem = path === undefined ? undefined : uiPointerProblem(path);
    if (problem) return `${field} path ${JSON.stringify(path)} ${problem}`;
  }
  return undefined;
}

function readComponents(list: unknown, path: string, into: Map<string, UiComponent>, surfaceCatalog: string | undefined): Problem {
  if (!Array.isArray(list) || list.length === 0) return `${path}: must be a non-empty list of components`;
  const seen = new Set<string>();
  for (const [index, raw] of list.entries()) {
    if (!isRecord(raw)) return `${path}[${index}]: must be a component object`;
    if (typeof raw.id !== "string" || !raw.id.trim()) return `${path}[${index}].id: must be a non-empty string`;
    if (seen.has(raw.id)) return `component "${raw.id}" appears twice in ${path}`;
    seen.add(raw.id);
    const problem = componentProblem(raw, surfaceCatalog);
    if (problem) return `component "${raw.id}": ${problem}`;
    into.set(raw.id, raw as UiComponent);
  }
  return undefined;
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

function scopeProblem(components: ReadonlyMap<string, UiComponent>): Problem {
  const outside = new Set<string>();
  const visit = (id: string): void => {
    const component = components.get(id);
    if (!component || outside.has(id)) return;
    outside.add(id);
    if (!isRecord(component.children)) uiChildIds(component).forEach(visit);
  };
  visit("root");
  for (const id of outside) {
    for (const { field, path } of bindingsOf(components.get(id)!)) {
      if (path === undefined) return `component "${id}": ${field} @index is only for a component inside a template.`;
      if (isRelative(path)) return `component "${id}": ${field} path ${JSON.stringify(path)} is relative, but "${id}" is not inside a template; start it with /.`;
    }
  }
  return undefined;
}

function treeProblem(components: ReadonlyMap<string, UiComponent>, dataModel: JsonValue | undefined): Problem {
  if (!components.has("root")) return 'no component has id "root"; the card is drawn from it';
  for (const component of components.values()) {
    for (const child of uiChildIds(component)) {
      if (!components.has(child)) return `component "${component.id}": child "${child}" is not a component in this card.`;
    }
  }
  const cycle = cyclePath(components);
  if (cycle) return `components form a cycle: ${cycle.join(" > ")}.`;
  const scoped = scopeProblem(components);
  if (scoped) return scoped;
  for (const component of components.values()) {
    const trigger = component.component === "Modal" ? components.get(String(component.trigger)) : undefined;
    if (trigger && trigger.component !== "Button") return `component "${component.id}": a Modal opens from a Button; trigger "${trigger.id}" is a ${trigger.component}.`;
  }
  for (const component of components.values()) {
    if (component.weight === undefined) continue;
    const parents = [...components.values()].filter((parent) => uiChildIds(parent).includes(component.id));
    if (!parents.length || parents.some((parent) => parent.component !== "Row" && parent.component !== "Column")) {
      return `component "${component.id}": weight is only for a direct child of a Row or Column.`;
    }
  }
  const card = { components: [...components.values()], dataModel };
  let drawn = 0;
  for (const { component, scope, depth } of uiDrawn(card)) {
    drawn += 1;
    if (drawn > UI_CARD_LIMITS.nodes) return `the card draws more than ${UI_CARD_LIMITS.nodes} components; the limit is ${UI_CARD_LIMITS.nodes}.`;
    if (depth > UI_CARD_LIMITS.depth) return `the card nests deeper than ${UI_CARD_LIMITS.depth} levels.`;
    const label = component.component === "Button" ? uiButtonLabel(card, component, scope) : undefined;
    if (label === "") return `component "${component.id}": a Button needs a Text inside it or an @accessibility label.`;
    if (label && label.length > UI_CARD_LIMITS.label) {
      return `component "${component.id}": a Button's label is ${label.length} characters; the limit is ${UI_CARD_LIMITS.label}, as the button shows it on one line and sends it as the person's request.`;
    }
  }
  return undefined;
}

function dataUpdate(body: Record<string, unknown>, at: string, data: JsonValue | undefined): UiParse<JsonValue> {
  const { path, value } = body;
  const unknown = Object.keys(body).find((key) => !["surfaceId", "path", "value"].includes(key));
  if (unknown) return fail(`${at}.updateDataModel: unknown field "${unknown}".`);
  if (!("value" in body)) return fail(`${at}.updateDataModel.value: is required; null removes what is at the path.`);
  if (path !== undefined && typeof path !== "string") return fail(`${at}.updateDataModel.path: must be a string.`);
  if (path !== undefined && !path.startsWith("/")) return fail(`${at}.updateDataModel.path: ${JSON.stringify(path)} must start with /.`);
  const problem = path === undefined ? undefined : uiPointerProblem(path);
  if (problem) return fail(`${at}.updateDataModel.path: ${JSON.stringify(path)} ${problem}.`);
  return { ok: true, value: updateDataModel(data, path ?? "/", value as JsonValue) };
}

function sizeProblem(value: unknown): Problem {
  const bytes = new TextEncoder().encode(JSON.stringify(value ?? null)).length;
  return bytes > UI_CARD_LIMITS.bytes ? `the card is ${bytes} bytes; the limit is ${UI_CARD_LIMITS.bytes}.` : undefined;
}

function readMessage(message: unknown, at: string): UiParse<{ kind: string; body: Record<string, unknown> }> {
  if (!isRecord(message)) return fail(`${at}: must be an A2UI message object.`);
  if (message.version !== "1.0") return fail(`${at}.version: must be "1.0".`);
  const kinds = Object.keys(message).filter((key) => key !== "version");
  if (kinds.length !== 1 || !MESSAGE_KINDS.includes(kinds[0]!)) return fail(`${at}: must hold exactly one of ${MESSAGE_KINDS.join(", ")}.`);
  const kind = kinds[0]!;
  const body = message[kind];
  if (!isRecord(body)) return fail(`${at}.${kind}: must be an object.`);
  return { ok: true, value: { kind, body } };
}

interface CardInProgress {
  components: Map<string, UiComponent>;
  data: JsonValue | undefined;
}

function applyUpdate(kind: string, body: Record<string, unknown>, at: string, { surfaceId, catalogId }: Pick<UiCard, "surfaceId" | "catalogId">, card: CardInProgress): Problem {
  if (kind !== "updateComponents" && kind !== "updateDataModel") return `${at}.${kind}: is not supported yet.`;
  if (body.surfaceId !== surfaceId) return `${at}.${kind}.surfaceId: must be "${surfaceId}", this card's surface.`;
  if (kind === "updateDataModel") {
    const updated = dataUpdate(body, at, card.data);
    if (!updated.ok) return updated.error;
    card.data = updated.value;
    return undefined;
  }
  const unknown = Object.keys(body).find((key) => key !== "surfaceId" && key !== "components");
  if (unknown) return `${at}.updateComponents: unknown field "${unknown}".`;
  return readComponents(body.components, `${at}.updateComponents.components`, card.components, catalogId);
}

function builtCard(surface: Omit<UiCard, "components" | "dataModel">, { components, data }: CardInProgress): UiParse<UiCard> {
  const problem = treeProblem(components, data);
  if (problem) return fail(problem);
  return { ok: true, value: { ...surface, components: [...components.values()], ...(data !== undefined ? { dataModel: data } : {}) } };
}

/** Validates the show_ui messages of one new card: A2UI v1.0 createSurface, then any updateComponents and updateDataModel
 * for its surface, applied in order. */
export function parseShowUi(messages: unknown): UiParse<UiCard> {
  const big = sizeProblem(messages);
  if (big) return fail(big);
  if (!Array.isArray(messages) || messages.length === 0) return fail("messages: must be a non-empty list of A2UI v1.0 messages.");
  const card: CardInProgress = { components: new Map(), data: undefined };
  let surface: Omit<UiCard, "components" | "dataModel"> | undefined;
  for (const [index, message] of messages.entries()) {
    const at = `messages[${index}]`;
    const read = readMessage(message, at);
    if (!read.ok) return read;
    const { kind, body } = read.value;
    if (kind === "createSurface") {
      if (surface) return fail(`${at}.createSurface: a card has one createSurface.`);
      const { surfaceId, catalogId, components: inline, dataModel, sendDataModel, metadata, ...rest } = body;
      if (Object.keys(rest).length) return fail(`${at}.createSurface: unknown field "${Object.keys(rest)[0]}".`);
      if (typeof surfaceId !== "string" || !surfaceId.trim()) return fail(`${at}.createSurface.surfaceId: must be a non-empty string.`);
      if (catalogId !== undefined && (typeof catalogId !== "string" || !UI_CATALOGS.includes(catalogId))) return fail(`${at}.createSurface.catalogId: must be ${UI_CATALOGS.join(" or ")}.`);
      if (dataModel !== undefined && !isRecord(dataModel)) return fail(`${at}.createSurface.dataModel: must be an object.`);
      if (sendDataModel !== undefined && typeof sendDataModel !== "boolean") return fail(`${at}.createSurface.sendDataModel: must be true or false.`);
      if (metadata !== undefined && !isRecord(metadata)) return fail(`${at}.createSurface.metadata: must be an object.`);
      surface = { surfaceId, ...(catalogId !== undefined ? { catalogId } : {}), ...(sendDataModel ? { sendDataModel: true as const } : {}) };
      card.data = dataModel as JsonValue | undefined;
      const problem = inline === undefined ? undefined : readComponents(inline, `${at}.createSurface.components`, card.components, surface.catalogId);
      if (problem) return fail(problem);
      continue;
    }
    if (kind === "deleteSurface") return fail(`${at}.deleteSurface: removes a card already shown; send it with that card's card_id.`);
    if (!surface) return fail(`${at}: the first message must be createSurface.`);
    const problem = applyUpdate(kind, body, at, surface, card);
    if (problem) return fail(problem);
  }
  if (!surface) return fail("messages: the first message must be createSurface.");
  return builtCard(surface, card);
}

export function parseUiUpdate(shown: UiCard, messages: unknown): UiParse<UiCard | "deleted"> {
  const big = sizeProblem(messages);
  if (big) return fail(big);
  if (!Array.isArray(messages)) return fail("messages: must be a list of A2UI v1.0 messages.");
  const card: CardInProgress = { components: new Map(shown.components.map((component) => [component.id, component])), data: shown.dataModel };
  for (const [index, message] of messages.entries()) {
    const at = `messages[${index}]`;
    const read = readMessage(message, at);
    if (!read.ok) return read;
    const { kind, body } = read.value;
    if (kind === "deleteSurface") {
      if (messages.length !== 1) return fail(`${at}.deleteSurface: send it on its own.`);
      const { surfaceId, ...rest } = body;
      if (Object.keys(rest).length) return fail(`${at}.deleteSurface: unknown field "${Object.keys(rest)[0]}".`);
      if (surfaceId !== shown.surfaceId) return fail(`${at}.deleteSurface.surfaceId: must be "${shown.surfaceId}", this card's surface.`);
      return { ok: true, value: "deleted" };
    }
    if (kind === "createSurface") return fail(`${at}.createSurface: this card is already shown; send updateComponents or updateDataModel to change it, or call show_ui without card_id for a new card.`);
    const problem = applyUpdate(kind, body, at, shown, card);
    if (problem) return fail(problem);
  }
  const surface = { surfaceId: shown.surfaceId, ...(shown.catalogId !== undefined ? { catalogId: shown.catalogId } : {}), ...(shown.sendDataModel ? { sendDataModel: true as const } : {}) };
  const updated = builtCard(surface, card);
  if (!updated.ok) return updated;
  const grown = sizeProblem(updated.value);
  return grown ? fail(grown) : updated;
}

/** A2UI v1.0 writes a heading as Markdown heading markers (`#` to `#####`) at the start of a Text's text. */
export function uiHeading(text: string): { level?: 1 | 2 | 3 | 4 | 5; text: string } {
  const marked = /^(#{1,5})\s+(.*)$/s.exec(text);
  return marked ? { level: marked[1]!.length as 1 | 2 | 3 | 4 | 5, text: marked[2]! } : { text };
}

function textsDrawn(card: CardData, from?: UiPlace): string[] {
  return [...uiDrawn(card, from)].flatMap(({ component, scope }) => {
    if (component.component !== "Text" && component.component !== "Badge" && component.component !== "Markdown") return [];
    const text = uiHeading(uiString(component.text, scope, card.dataModel).trim()).text.trim();
    return text ? [text] : [];
  });
}

export function uiAccessibleLabel(component: UiComponent): string | undefined {
  const label = isRecord(component["@accessibility"]) ? component["@accessibility"].label : undefined;
  return typeof label === "string" && label.trim() ? label.trim() : undefined;
}

export function uiButtonLabel(card: CardData, button: UiComponent, scope: UiScope = UI_ROOT_SCOPE): string {
  return textsDrawn(card, { id: button.id, scope }).join(" ") || uiAccessibleLabel(button) || "";
}

/** The first of a Button's @checks that fails where it is drawn, with the message A2UI says to show for it, if any. */
export function uiFailedCheck(card: CardData, button: UiComponent, scope: UiScope): { message?: string } | undefined {
  for (const rule of Array.isArray(button["@checks"]) ? button["@checks"] : []) {
    if (!isRecord(rule)) continue;
    const outcome = uiValue(rule.condition, scope, card.dataModel);
    if (uiTruthy(outcome)) continue;
    const own = typeof rule.message === "string" ? rule.message : undefined;
    const given = isRecord(outcome) && typeof outcome.message === "string" ? outcome.message : undefined;
    const message = isRecord(rule.condition) && "@path" in rule.condition ? given ?? own : own ?? given;
    return message ? { message } : {};
  }
  return undefined;
}

export function uiButtonLink(card: CardData, button: UiComponent, scope: UiScope): { opens: string } | { blocked: true } | undefined {
  const call = isRecord(button.action) && isRecord(button.action.functionCall) ? button.action.functionCall : undefined;
  if (!call || !isRecord(call.args)) return undefined;
  const url = uiString(call.args.url, scope, card.dataModel);
  return /^https?:\/\/\S+$/i.test(url) ? { opens: url } : { blocked: true };
}

export function uiCardFallbackText(card: UiCard): string {
  const text = textsDrawn(card).join("\n");
  return text.length <= UI_CARD_LIMITS.fallback ? text : `${text.slice(0, UI_CARD_LIMITS.fallback - 1).trimEnd()}…`;
}

/** A card action: A2UI v1.0's action message body, plus the card (its message id), the version it was tapped on and,
 * for a card made with sendDataModel, all its card data. The server builds it from the stored card; only the card id,
 * the button id, the template item (`scope`, a JSON Pointer) and the version come from the client. */
export interface UiCardAction {
  name: string;
  surfaceId: string;
  sourceComponentId: string;
  timestamp: string;
  context: Record<string, JsonValue>;
  cardId: string;
  version: number;
  dataModel?: JsonValue;
}

function enteredText(component: UiComponent, value: JsonValue | undefined, scope: UiScope, data: JsonValue | undefined): string {
  switch (component.component) {
    case "TextField":
      if (typeof value !== "string") return "";
      return component.variant === "longText" ? value.trim() : value.trim().replace(/\s+/g, " ");
    case "CheckBox":
      return value === true ? "yes" : "";
    case "ChoicePicker": {
      const options = Array.isArray(component.options) ? component.options.flatMap((option) => (isRecord(option) ? [option] : [])) : [];
      const picked = Array.isArray(value) ? options.filter((option) => value.includes(option.value as JsonValue)) : [];
      return picked.map((option) => uiString(option.label as JsonValue, scope, data)).join(", ");
    }
    case "DateTimeInput":
      return typeof value === "string" ? value.replace("T", " ") : "";
    default:
      return typeof value === "number" ? String(value) : "";
  }
}

function enteredLines(card: CardData): string[] {
  return [...uiDrawn(card)].flatMap(({ component, scope }) => {
    if (!UI_INPUTS.has(component.component)) return [];
    const entered = enteredText(component, uiInputValue(card, component, scope), scope, card.dataModel);
    const name = uiString(component.label, scope, card.dataModel).trim() || uiAccessibleLabel(component);
    return entered && name ? [`${name}: ${entered}`] : [];
  });
}

export function uiCardAction(card: UiCardPayload, tap: { cardId: string; componentId: string; scope?: string }, at: Date): { action: UiCardAction; label: string; text: string } | undefined {
  const place = [...uiDrawn(card)].find(({ component, scope }) => component.id === tap.componentId && component.component === "Button" && scope.path === (tap.scope ?? ""));
  const event = isRecord(place?.component.action) && isRecord(place.component.action.event) ? place.component.action.event : undefined;
  if (!place || !event || typeof event.name !== "string") return undefined;
  const context = isRecord(event.context) ? event.context : {};
  const label = uiButtonLabel(card, place.component, place.scope);
  return {
    action: {
      name: event.name,
      surfaceId: card.surfaceId,
      sourceComponentId: place.id,
      timestamp: at.toISOString(),
      context: Object.fromEntries(Object.entries(context).map(([key, value]) => [key, uiValue(value as JsonValue, place.scope, card.dataModel) ?? null])),
      cardId: tap.cardId,
      version: card.version,
      ...(card.sendDataModel ? { dataModel: card.dataModel ?? {} } : {}),
    },
    label,
    text: [label, ...enteredLines(card)].join("\n"),
  };
}

const DATE_TIME_FORMS = { date: /^\d{4}-\d{2}-\d{2}$/, time: /^\d{2}:\d{2}$/, both: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/ };

function inputValueProblem(component: UiComponent, value: unknown): Problem {
  const inRange = (low: JsonValue | undefined, high: JsonValue | undefined) =>
    typeof value === "number" && Number.isFinite(value) && !(typeof low === "number" && value < low) && !(typeof high === "number" && value > high)
      ? undefined : "must be a number in the input's range";
  switch (component.component) {
    case "TextField":
      return typeof value === "string" && value.length <= UI_CARD_LIMITS.text ? undefined : `must be text of at most ${UI_CARD_LIMITS.text} characters`;
    case "CheckBox":
      return typeof value === "boolean" ? undefined : "must be true or false";
    case "ChoicePicker": {
      const offered = Array.isArray(component.options) ? component.options.map((option) => (isRecord(option) ? option.value : undefined)) : [];
      if (!Array.isArray(value) || !value.every((one) => typeof one === "string" && offered.includes(one))) return "must be a list of the picker's option values";
      return component.variant === "multipleSelection" || value.length <= 1 ? undefined : "must hold one value at most";
    }
    case "Slider":
      return inRange(component.min ?? 0, component.max);
    case "NumberStepper":
      return inRange(component.min, component.max);
    case "DateTimeInput": {
      const forms = [component.enableDate === true && DATE_TIME_FORMS.date, component.enableTime === true && DATE_TIME_FORMS.time,
        component.enableDate === true && component.enableTime === true && DATE_TIME_FORMS.both].filter((form) => form !== false);
      return typeof value === "string" && (value === "" || forms.some((form) => form.test(value))) ? undefined : "must be an ISO 8601 date or time the input can pick";
    }
    default:
      return "is not an input";
  }
}

export function uiInputValue(card: CardData, input: UiComponent, scope: UiScope): JsonValue | undefined {
  return uiValue(input.value, scope, card.dataModel);
}

export function uiInputWrite(card: CardData, input: { componentId: string; scope?: UiScope["path"]; value: unknown }): UiParse<JsonValue> {
  const place = [...uiDrawn(card)].find(({ component, scope }) => component.id === input.componentId && UI_INPUTS.has(component.component) && scope.path === (input.scope ?? ""));
  const binding = place && isRecord(place.component.value) ? place.component.value["@path"] : undefined;
  if (!place || typeof binding !== "string") return fail("That input is not on this card.");
  const problem = inputValueProblem(place.component, input.value);
  if (problem) return fail(`The value for ${place.component.component} "${place.id}" ${problem}.`);
  return { ok: true, value: writeAt(card.dataModel, keysOf(binding, place.scope), input.value as JsonValue) ?? {} };
}
