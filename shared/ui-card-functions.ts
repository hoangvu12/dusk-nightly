import { isRecord, type JsonObject, type JsonValue } from "./json.ts";
import { regexProblem, UI_REGEX_MAX_VALUE } from "./ui-regex.ts";

export const UI_BASIC_CATALOG = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
/** dusk's own catalog: every basic component and function plus dusk's extras. */
export const UI_DUSK_CATALOG = "https://dusk.bot/a2ui/v1_0/catalog.json";
export const UI_CATALOGS = [UI_BASIC_CATALOG, UI_DUSK_CATALOG];

export const UI_FILTER_OPERATORS = ["equals", "notEquals", "contains"] as const;

const LOCALE_SHARED_BY_CARD_AND_BOT = "en-US";
const MAX_NESTING = 20;

type Problem = string | undefined;
type Dynamic = "value" | "string" | "number" | "boolean" | "url";
type Arg = Dynamic | "booleans" | "pattern" | "count" | "limit" | "field" | "operator";

interface FunctionSpec {
  args: Record<string, Arg>;
  required: string[];
  minOrMax?: true;
  dusk?: true;
  onPress?: true;
}

const FUNCTIONS: Record<string, FunctionSpec> = {
  required: { args: { value: "value" }, required: ["value"] },
  regex: { args: { value: "string", pattern: "pattern" }, required: ["value", "pattern"] },
  length: { args: { value: "value", min: "count", max: "count" }, required: ["value"], minOrMax: true },
  numeric: { args: { value: "number", min: "limit", max: "limit" }, required: ["value"], minOrMax: true },
  email: { args: { value: "string" }, required: ["value"] },
  formatString: { args: { value: "string" }, required: ["value"] },
  formatNumber: { args: { value: "number", decimals: "number", grouping: "boolean" }, required: ["value"] },
  formatCurrency: { args: { value: "number", currency: "string", decimals: "number", grouping: "boolean" }, required: ["value", "currency"] },
  formatDate: { args: { value: "value", format: "string" }, required: ["value", "format"] },
  pluralize: { args: { value: "number", zero: "string", one: "string", two: "string", few: "string", many: "string", other: "string" }, required: ["value", "other"] },
  openUrl: { args: { url: "url" }, required: ["url"], onPress: true },
  and: { args: { values: "booleans" }, required: ["values"] },
  or: { args: { values: "booleans" }, required: ["values"] },
  not: { args: { value: "boolean" }, required: ["value"] },
  filter: { args: { array: "value", field: "field", operator: "operator", value: "value" }, required: ["array", "field", "operator", "value"], dusk: true },
};

const BASIC_NAMES = Object.keys(FUNCTIONS).filter((name) => !FUNCTIONS[name]!.dusk);
const CAN_CALL = `This card can call ${BASIC_NAMES.join(", ")}, and from dusk's catalog filter.`;

export function uiPointerProblem(path: string): Problem {
  return /~(?![01])/.test(path) ? "is not a JSON Pointer; write ~ as ~0 and / inside a key as ~1" : undefined;
}

function plain(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(plain);
  if (!isRecord(value)) return value === null || ["string", "number", "boolean"].includes(typeof value);
  return Object.entries(value).every(([key, inner]) => !key.startsWith("@") && plain(inner));
}

function indexProblem(call: Record<string, unknown>): Problem {
  const unknown = Object.keys(call).find((key) => key !== "@call" && key !== "args");
  if (unknown) return `@index has an unknown field "${unknown}"`;
  const { args } = call;
  if (args === undefined) return undefined;
  if (!isRecord(args) || Object.keys(args).some((key) => key !== "offset")) return "@index args must be {offset?}";
  return args.offset === undefined || (typeof args.offset === "number" && Number.isInteger(args.offset)) ? undefined : "@index offset must be a whole number";
}

/** Why a bound value (a data binding or a function call) is not one this card can use, if it is not. `catalog` is the
 * surface's catalog, which a call without its own catalogId resolves against. */
export function uiBoundProblem(value: Record<string, unknown>, catalog: string | undefined, depth = 0): Problem {
  if ("@path" in value) {
    if (Object.keys(value).length !== 1) return "a data binding is {\"@path\": path} and nothing else";
    return typeof value["@path"] === "string" ? undefined : "@path must be a string";
  }
  return callProblem(value, catalog, false, depth);
}

const bound = (value: unknown): value is Record<string, unknown> => isRecord(value) && ("@path" in value || "@call" in value);

function dynamicProblem(value: unknown, kind: Dynamic, catalog: string | undefined, depth: number): Problem {
  if (bound(value)) return uiBoundProblem(value, catalog, depth);
  switch (kind) {
    case "string": return typeof value === "string" ? undefined : "must be a string, a data binding or a function call";
    case "number": return typeof value === "number" ? undefined : "must be a number, a data binding or a function call";
    case "boolean": return typeof value === "boolean" ? undefined : "must be true, false, a data binding or a function call";
    case "url": return typeof value === "string" && /^https?:\/\/\S+$/i.test(value) ? undefined : "must be an http:// or https:// address, a data binding or a function call";
    case "value": return plain(value) ? undefined : "keys starting with @ are only @path and @call";
  }
}

function argProblem(kind: Arg, value: unknown, catalog: string | undefined, depth: number): Problem {
  switch (kind) {
    case "pattern": return typeof value === "string" ? regexProblem(value) : "must be a regular expression written as a string";
    case "count": return Number.isInteger(value) && (value as number) >= 0 ? undefined : "must be a whole number from 0";
    case "limit": return typeof value === "number" && Number.isFinite(value) ? undefined : "must be a number";
    case "field": return typeof value === "string" && value ? undefined : "must be the name of a field in each item";
    case "operator": return typeof value === "string" && (UI_FILTER_OPERATORS as readonly string[]).includes(value) ? undefined : `must be one of ${UI_FILTER_OPERATORS.join(", ")}`;
    case "booleans": {
      if (!Array.isArray(value) || value.length < 2) return "must be a list of at least 2 values";
      for (const [index, inner] of value.entries()) {
        const problem = dynamicProblem(inner, "boolean", catalog, depth);
        if (problem) return `[${index}] ${problem}`;
      }
      return undefined;
    }
    default: return dynamicProblem(value, kind, catalog, depth);
  }
}

function callProblem(call: Record<string, unknown>, catalog: string | undefined, onPress: boolean, depth: number): Problem {
  if (depth > MAX_NESTING) return `function calls nest deeper than ${MAX_NESTING}`;
  const name = call["@call"];
  if (typeof name !== "string") return "@call must be a function name";
  if (name === "@index") return indexProblem(call);
  const unknownKey = Object.keys(call).find((key) => !["@call", "args", "catalogId"].includes(key));
  if (unknownKey) return `${name} has an unknown field "${unknownKey}"`;
  if (call.catalogId !== undefined && !UI_CATALOGS.includes(call.catalogId as string)) return `${name} catalogId must be ${UI_CATALOGS.join(" or ")}`;
  const spec = Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name]! : undefined;
  if (!spec) return `unknown function "${name}". ${CAN_CALL}`;
  const resolved = (call.catalogId as string | undefined) ?? catalog;
  if (spec.dusk && resolved !== UI_DUSK_CATALOG) return `"${name}" is in dusk's catalog; set catalogId on createSurface, or catalogId on this call, to ${UI_DUSK_CATALOG}`;
  if (spec.onPress && !onPress) return `${name} runs only when the person presses a Button: action {"functionCall": {"@call": "${name}", ...}}`;
  const { args } = call;
  if (!isRecord(args)) return `${name} needs args`;
  const unknownArg = Object.keys(args).find((key) => !Object.hasOwn(spec.args, key));
  if (unknownArg) return `${name} has no argument "${unknownArg}"`;
  const missing = spec.required.find((key) => args[key] === undefined);
  if (missing) return `${name} needs args.${missing}`;
  if (spec.minOrMax && args.min === undefined && args.max === undefined) return `${name} needs args.min, args.max or both`;
  for (const [key, value] of Object.entries(args)) {
    const problem = argProblem(spec.args[key]!, value, resolved, depth + 1);
    if (problem) return `${name} args.${key} ${problem}`;
  }
  if (name === "formatString" && typeof args.value === "string") {
    const parsed = uiTemplate(args.value);
    if (typeof parsed === "string") return `formatString args.value ${parsed}`;
    for (const part of parsed) {
      if (typeof part === "string") continue;
      const problem = typeof part["@path"] === "string" ? uiPointerProblem(part["@path"]) : uiBoundProblem(part, resolved, depth + 1);
      if (problem) return `formatString args.value ${problem}`;
    }
  }
  return undefined;
}

/** Why a Button's {"functionCall": ...} action is not one this card can run, if it is not. */
export function uiPressCallProblem(call: unknown, catalog: string | undefined): Problem {
  if (!isRecord(call)) return "functionCall must be {\"@call\": name, args}";
  if (call["@call"] !== "openUrl") return "a functionCall action can only run openUrl; to tell the bot, use {event:{name}}";
  return callProblem(call, catalog, true, 0);
}

type TemplatePart = string | Record<string, JsonValue>;

class Scanner {
  at = 0;
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
  peek(ahead = 0): string { return this.text[this.at + ahead] ?? ""; }
  starts(word: string): boolean { return this.text.startsWith(word, this.at); }
  space(): void { while (/\s/.test(this.peek())) this.at += 1; }
}

class TemplateError extends Error {}

function inside(scanner: Scanner): string {
  const start = scanner.at;
  let open = 1;
  while (open > 0) {
    const next = scanner.peek();
    if (!next) throw new TemplateError("has a ${ with no closing }");
    scanner.at += 1;
    if (next === "{") open += 1;
    else if (next === "}") open -= 1;
    else if (next === "'" || next === "\"") {
      while (scanner.peek() && scanner.peek() !== next) scanner.at += scanner.peek() === "\\" ? 2 : 1;
      scanner.at += 1;
    }
  }
  return scanner.text.slice(start, scanner.at - 1);
}

function expression(text: string, depth: number): JsonValue {
  if (depth > MAX_NESTING) throw new TemplateError(`nests deeper than ${MAX_NESTING}`);
  const scanner = new Scanner(text.trim());
  const value = operand(scanner, depth);
  scanner.space();
  if (scanner.peek()) throw new TemplateError(`has "${scanner.text.slice(scanner.at)}" where the expression should end`);
  return value;
}

function operand(scanner: Scanner, depth: number): JsonValue {
  scanner.space();
  if (scanner.starts("${")) {
    scanner.at += 2;
    return expression(inside(scanner), depth + 1);
  }
  const quote = scanner.peek();
  if (quote === "'" || quote === "\"") {
    scanner.at += 1;
    let text = "";
    while (scanner.peek() !== quote) {
      if (!scanner.peek()) throw new TemplateError(`has a string with no closing ${quote}`);
      const next = scanner.text[scanner.at++]!;
      if (next !== "\\") text += next;
      else {
        const escaped = scanner.text[scanner.at++] ?? "";
        text += ({ n: "\n", t: "\t", r: "\r" } as Record<string, string>)[escaped] ?? escaped;
      }
    }
    scanner.at += 1;
    return text;
  }
  const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(scanner.text.slice(scanner.at));
  if (number) {
    scanner.at += number[0].length;
    return Number(number[0]);
  }
  const word = /^@?[^\s(),:'"{}$]*/.exec(scanner.text.slice(scanner.at))![0];
  scanner.at += word.length;
  scanner.space();
  if (scanner.peek() !== "(") {
    if (word === "true" || word === "false") return word === "true";
    if (word === "null") return null;
    if (!word || word.startsWith("@")) throw new TemplateError(`has "${word}" where a path, a value or a call should be`);
    return { "@path": word };
  }
  scanner.at += 1;
  const args: JsonObject = {};
  for (scanner.space(); scanner.peek() !== ")"; scanner.space()) {
    const name = /^[A-Za-z_]\w*/.exec(scanner.text.slice(scanner.at))?.[0];
    if (!name) throw new TemplateError(`calls ${word} with an argument that has no name; write name: value`);
    scanner.at += name.length;
    scanner.space();
    if (scanner.peek() !== ":") throw new TemplateError(`calls ${word} without a : after ${name}`);
    scanner.at += 1;
    Object.defineProperty(args, name, { value: operand(scanner, depth + 1), enumerable: true, writable: true, configurable: true });
    scanner.space();
    if (scanner.peek() === ",") scanner.at += 1;
    else if (scanner.peek() !== ")") throw new TemplateError(`calls ${word} without a closing )`);
  }
  scanner.at += 1;
  return { "@call": word, args };
}

/** A formatString template as its plain text and its `${...}` parts, each a data binding or a function call; or why it
 * does not parse. */
export function uiTemplate(text: string): TemplatePart[] | string {
  const scanner = new Scanner(text);
  const parts: TemplatePart[] = [];
  let plainText = "";
  try {
    while (scanner.peek()) {
      if (scanner.starts("\\${")) {
        plainText += "${";
        scanner.at += 3;
      } else if (scanner.starts("${")) {
        scanner.at += 2;
        const value = expression(inside(scanner), 1);
        parts.push(plainText, isRecord(value) ? value : String(value ?? ""));
        plainText = "";
      } else {
        plainText += scanner.peek();
        scanner.at += 1;
      }
    }
  } catch (error) {
    if (error instanceof TemplateError) return error.message;
    throw error;
  }
  parts.push(plainText);
  return parts.filter((part) => part !== "");
}

export interface UiEvaluation {
  value(input: JsonValue | undefined): JsonValue | undefined;
  index?: number;
}

/** A value as text, converted as A2UI converts it: nothing is "", an object or array is its JSON. */
export function uiText(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** A2UI's DynamicBoolean coercion: a validation result is its `valid`, "true" in any case is true, 0 and nothing are false. */
export function uiTruthy(value: JsonValue | undefined): boolean {
  if (typeof value === "boolean") return value;
  if (isRecord(value)) return value.valid === true;
  if (typeof value === "string") return value.toLowerCase() === "true";
  return typeof value === "number" && value !== 0;
}

function numeric(value: JsonValue | undefined): number {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim())) return Number(value.trim());
  return Number.NaN;
}

const checked = (valid: boolean): JsonObject => ({ valid });
const within = (amount: number, min: unknown, max: unknown) => !(typeof min === "number" && amount < min) && !(typeof max === "number" && amount > max);
const EMAIL = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const DATE_TOKENS = /yyyy|yy|MMMM|MMM|MM|M|EEEE|E|dd|d|HH|H|hh|h|mm|ss|a/g;

function numberFormat(decimals: JsonValue | undefined, grouping: JsonValue | undefined, currency?: string): Intl.NumberFormat {
  const places = typeof decimals === "number" && Number.isFinite(decimals) ? Math.min(20, Math.max(0, Math.round(decimals))) : undefined;
  return new Intl.NumberFormat(LOCALE_SHARED_BY_CARD_AND_BOT, {
    ...(currency ? { style: "currency", currency } : {}),
    ...(places !== undefined ? { minimumFractionDigits: places, maximumFractionDigits: places } : {}),
    useGrouping: grouping === undefined || uiTruthy(grouping),
  });
}

function formatDate(value: JsonValue | undefined, pattern: string): string {
  const written = /^([+-]?\d{4,6})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(uiText(value));
  if (!written) return "";
  const [year, month, day, hours = 0, minutes = 0, seconds = 0] = written.slice(1, 7).map((part) => (part === undefined ? undefined : Number(part))) as number[];
  const date = new Date(Date.UTC(year!, month! - 1, day!, hours, minutes, seconds));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month! - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hours || date.getUTCMinutes() !== minutes) return "";
  if (pattern === "ISO") return new Date(written[7] ? uiText(value) : `${uiText(value)}Z`).toISOString();
  const name = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE_SHARED_BY_CARD_AND_BOT, { ...options, timeZone: "UTC" }).format(date);
  const pad = (amount: number) => String(amount).padStart(2, "0");
  const tokens: Record<string, () => string> = {
    yyyy: () => String(year), yy: () => String(year).slice(-2),
    MMMM: () => name({ month: "long" }), MMM: () => name({ month: "short" }), MM: () => pad(month!), M: () => String(month),
    EEEE: () => name({ weekday: "long" }), E: () => name({ weekday: "short" }),
    dd: () => pad(day!), d: () => String(day),
    HH: () => pad(hours), H: () => String(hours), hh: () => pad(hours % 12 || 12), h: () => String(hours % 12 || 12),
    mm: () => pad(minutes), ss: () => pad(seconds), a: () => (hours < 12 ? "AM" : "PM"),
  };
  return pattern.replace(DATE_TOKENS, (token) => tokens[token]!());
}

function matches(value: JsonValue | undefined, pattern: string): boolean {
  const text = uiText(value);
  if ([...text].length > UI_REGEX_MAX_VALUE || regexProblem(pattern)) return false;
  return new RegExp(pattern, "u").test(text);
}

function filtered(items: JsonValue | undefined, field: string, operator: unknown, wanted: JsonValue | undefined): JsonValue[] {
  if (!Array.isArray(items)) return [];
  const values = (Array.isArray(wanted) ? wanted : [wanted]).map(uiText).map((value) => value.trim()).filter(Boolean);
  if (!values.length) return items;
  const fieldOf = (item: JsonValue) => uiText(isRecord(item) ? item[field] : undefined);
  if (operator === "contains") return items.filter((item) => values.some((value) => fieldOf(item).toLocaleLowerCase().includes(value.toLocaleLowerCase())));
  const equal = (item: JsonValue) => values.includes(fieldOf(item));
  return items.filter((item) => (operator === "notEquals" ? !equal(item) : equal(item)));
}

/** Runs a function call the way the renderer does. A call never has a side effect here: openUrl runs only from a press. */
export function uiCall(call: Record<string, JsonValue>, at: UiEvaluation): JsonValue | undefined {
  const args = isRecord(call.args) ? call.args : {};
  const arg = (key: string) => at.value(args[key]);
  switch (call["@call"]) {
    case "@index": {
      const offset = arg("offset");
      return at.index === undefined ? undefined : at.index + (typeof offset === "number" ? offset : 0);
    }
    case "required": {
      const value = arg("value");
      return checked(!(value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)));
    }
    case "regex": return checked(matches(arg("value"), String(args.pattern)));
    case "length": {
      const value = arg("value");
      return checked(within(typeof value === "string" || Array.isArray(value) ? value.length : 0, args.min, args.max));
    }
    case "numeric": {
      const amount = numeric(arg("value"));
      return checked(Number.isFinite(amount) && within(amount, args.min, args.max));
    }
    case "email": {
      const value = arg("value");
      return checked(typeof value === "string" && EMAIL.test(value));
    }
    case "formatString": {
      const template = uiTemplate(uiText(arg("value")));
      return typeof template === "string" ? "" : template.map((part) => (typeof part === "string" ? part : uiText(at.value(part)))).join("");
    }
    case "formatNumber": {
      const amount = numeric(arg("value"));
      return Number.isFinite(amount) ? numberFormat(arg("decimals"), arg("grouping")).format(amount) : "";
    }
    case "formatCurrency": {
      const amount = numeric(arg("value"));
      if (!Number.isFinite(amount)) return "";
      const currency = uiText(arg("currency")).toUpperCase();
      const decimals = arg("decimals") ?? 2;
      try {
        return numberFormat(decimals, arg("grouping"), currency).format(amount);
      } catch {
        return `${currency} ${numberFormat(decimals, arg("grouping")).format(amount)}`;
      }
    }
    case "formatDate": return formatDate(arg("value"), uiText(arg("format")) || "yyyy-MM-dd");
    case "pluralize": {
      const amount = numeric(arg("value"));
      const exact = amount === 0 ? "zero" : amount === 1 ? "one" : amount === 2 ? "two" : undefined;
      const category = exact && args[exact] !== undefined ? exact : Number.isFinite(amount) ? new Intl.PluralRules(LOCALE_SHARED_BY_CARD_AND_BOT).select(amount) : "other";
      return uiText(arg(args[category] === undefined ? "other" : category));
    }
    case "and": return Array.isArray(args.values) && args.values.every((value) => uiTruthy(at.value(value)));
    case "or": return Array.isArray(args.values) && args.values.some((value) => uiTruthy(at.value(value)));
    case "not": return !uiTruthy(arg("value"));
    case "filter": return filtered(arg("array"), String(args.field), args.operator, arg("value"));
    default: return undefined;
  }
}
