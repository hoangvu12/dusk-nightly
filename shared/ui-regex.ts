type Ranges = ReadonlyArray<readonly [number, number]>;

type Node =
  | { kind: "set"; ranges: Ranges }
  | { kind: "empty" }
  | { kind: "look"; body: Node }
  | { kind: "seq"; items: Node[] }
  | { kind: "alt"; branches: Node[] }
  | { kind: "group"; body: Node }
  | { kind: "repeat"; body: Node; min: number; max?: number };

const MAX_PATTERN = 256;
export const UI_REGEX_MAX_VALUE = 4096;
const TOP = 0x10ffff;

const DIGIT: Ranges = [[0x30, 0x39]];
const WORD: Ranges = [[0x30, 0x39], [0x41, 0x5a], [0x5f, 0x5f], [0x61, 0x7a]];
const SPACE: Ranges = [[0x09, 0x0d], [0x20, 0x20], [0xa0, 0xa0], [0x1680, 0x1680], [0x2000, 0x200a], [0x2028, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff]];
const LINE: Ranges = [[0x0a, 0x0a], [0x0d, 0x0d], [0x2028, 0x2029]];
const CONTROL: Record<string, number> = { t: 0x09, n: 0x0a, v: 0x0b, f: 0x0c, r: 0x0d };
const SYNTAX = new Set("^$\\.*+?()[]{}|/-");

function complement(ranges: Ranges): Ranges {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const gaps: Array<[number, number]> = [];
  let next = 0;
  for (const [low, high] of sorted) {
    if (low > next) gaps.push([next, low - 1]);
    next = Math.max(next, high + 1);
  }
  if (next <= TOP) gaps.push([next, TOP]);
  return gaps;
}

const overlap = (a: Ranges, b: Ranges) => a.some(([low, high]) => b.some(([from, to]) => low <= to && from <= high));

const CLASS_ESCAPES: Record<string, Ranges> = { d: DIGIT, D: complement(DIGIT), w: WORD, W: complement(WORD), s: SPACE, S: complement(SPACE) };

class Unsupported extends Error {}

class Parser {
  at = 0;
  readonly points: string[];
  constructor(points: string[]) {
    this.points = points;
  }
  peek(ahead = 0): string | undefined { return this.points[this.at + ahead]; }
  take(): string { return this.points[this.at++]!; }
  done(): boolean { return this.at >= this.points.length; }
}

function hex(parser: Parser, digits: number): number {
  let text = "";
  for (let index = 0; index < digits; index += 1) text += parser.take();
  return parseInt(text, 16);
}

function escape(parser: Parser, inClass: boolean): Ranges | "boundary" {
  const letter = parser.take();
  if (CLASS_ESCAPES[letter]) return CLASS_ESCAPES[letter];
  if (letter === "b" || letter === "B") {
    if (inClass && letter === "b") return [[0x08, 0x08]];
    return "boundary";
  }
  if (CONTROL[letter] !== undefined) return [[CONTROL[letter], CONTROL[letter]]];
  if (letter === "0" && !/\d/.test(parser.peek() ?? "")) return [[0, 0]];
  if (letter === "x") {
    const code = hex(parser, 2);
    return [[code, code]];
  }
  if (letter === "u") {
    let code: number;
    if (parser.peek() === "{") {
      parser.take();
      let text = "";
      while (parser.peek() !== "}") text += parser.take();
      parser.take();
      code = parseInt(text, 16);
    } else code = hex(parser, 4);
    return [[code, code]];
  }
  if (/[1-9]/.test(letter) || letter === "k") throw new Unsupported("backreferences are not allowed");
  if (letter === "p" || letter === "P") throw new Unsupported("\\p{...} is not allowed");
  if (letter === "c") throw new Unsupported("\\c is not allowed");
  if (SYNTAX.has(letter)) {
    const code = letter.codePointAt(0)!;
    return [[code, code]];
  }
  throw new Unsupported(`\\${letter} is not allowed`);
}

function characterClass(parser: Parser): Node {
  const negated = parser.peek() === "^";
  if (negated) parser.take();
  const ranges: Array<readonly [number, number]> = [];
  const atom = (): Ranges => {
    if (parser.peek() !== "\\") {
      const code = parser.take().codePointAt(0)!;
      return [[code, code]];
    }
    parser.take();
    const escaped = escape(parser, true);
    return escaped === "boundary" ? [] : escaped;
  };
  while (parser.peek() !== "]") {
    const low = atom();
    if (parser.peek() === "-" && parser.peek(1) !== "]" && low.length === 1 && low[0]![0] === low[0]![1]) {
      parser.take();
      const high = atom();
      ranges.push([low[0]![0], high[0]![1]]);
    } else ranges.push(...low);
  }
  parser.take();
  return { kind: "set", ranges: negated ? complement(ranges) : ranges };
}

function group(parser: Parser): Node {
  if (parser.peek() !== "?") return { kind: "group", body: disjunction(parser, true) };
  parser.take();
  const kind = parser.take();
  if (kind === ":") return { kind: "group", body: disjunction(parser, true) };
  if (kind === "=" || kind === "!") return { kind: "look", body: disjunction(parser, true) };
  if (kind === "<") throw new Unsupported(parser.peek() === "=" || parser.peek() === "!" ? "lookbehind is not allowed" : "named groups are not allowed");
  throw new Unsupported("inline flags are not allowed");
}

function atom(parser: Parser): Node {
  const next = parser.take();
  if (next === "^" || next === "$") return { kind: "empty" };
  if (next === ".") return { kind: "set", ranges: complement(LINE) };
  if (next === "(") return group(parser);
  if (next === "[") return characterClass(parser);
  if (next === "\\") {
    const escaped = escape(parser, false);
    return escaped === "boundary" ? { kind: "empty" } : { kind: "set", ranges: escaped };
  }
  const code = next.codePointAt(0)!;
  return { kind: "set", ranges: [[code, code]] };
}

function quantified(parser: Parser, body: Node): Node {
  const sign = parser.peek();
  let bounds: { min: number; max?: number } | undefined;
  if (sign === "*") bounds = { min: 0 };
  else if (sign === "+") bounds = { min: 1 };
  else if (sign === "?") bounds = { min: 0, max: 1 };
  else if (sign === "{") {
    const rest = parser.points.slice(parser.at).join("");
    const braces = /^\{(\d+)(,(\d*))?\}/.exec(rest);
    if (braces) {
      bounds = { min: Number(braces[1]), ...(braces[2] === undefined ? { max: Number(braces[1]) } : braces[3] ? { max: Number(braces[3]) } : {}) };
      parser.at += [...braces[0]].length - 1;
    }
  }
  if (!bounds) return body;
  parser.take();
  if (parser.peek() === "?") parser.take();
  return { kind: "repeat", body, ...bounds };
}

function disjunction(parser: Parser, closes = false): Node {
  const branches: Node[] = [];
  for (;;) {
    const items: Node[] = [];
    while (!parser.done() && parser.peek() !== "|" && parser.peek() !== ")") items.push(quantified(parser, atom(parser)));
    branches.push(items.length === 1 ? items[0]! : { kind: "seq", items });
    if (parser.peek() !== "|") break;
    parser.take();
  }
  if (closes) parser.take();
  return branches.length === 1 ? branches[0]! : { kind: "alt", branches };
}

const unwrap = (node: Node): Node => (node.kind === "group" ? unwrap(node.body) : node);

function nullable(node: Node): boolean {
  switch (node.kind) {
    case "set": return false;
    case "empty": case "look": return true;
    case "seq": return node.items.every(nullable);
    case "alt": return node.branches.some(nullable);
    case "group": return nullable(node.body);
    case "repeat": return node.min === 0 || nullable(node.body);
  }
}

function first(node: Node): Ranges {
  switch (node.kind) {
    case "set": return node.ranges;
    case "empty": case "look": return [];
    case "seq": {
      const found: Array<readonly [number, number]> = [];
      for (const item of node.items) {
        found.push(...first(item));
        if (!nullable(item)) break;
      }
      return found;
    }
    case "alt": return node.branches.flatMap(first);
    case "group": case "repeat": return first(node.body);
  }
}

function chars(node: Node): Ranges {
  switch (node.kind) {
    case "set": return node.ranges;
    case "empty": return [];
    case "seq": return node.items.flatMap(chars);
    case "alt": return node.branches.flatMap(chars);
    case "look": case "group": case "repeat": return chars(node.body);
  }
}

const children = (node: Node): Node[] =>
  node.kind === "seq" ? node.items : node.kind === "alt" ? node.branches : node.kind === "set" || node.kind === "empty" ? [] : [node.body];

const unbounded = (node: Node): boolean => (node.kind === "repeat" && node.max === undefined) || children(node).some(unbounded);
const looseRepeat = (node: Node): boolean => {
  const inner = unwrap(node);
  return inner.kind === "repeat" && inner.max === undefined;
};

function backtracks(node: Node): string | undefined {
  if (node.kind === "repeat" && (node.max === undefined || node.max > 1) && unbounded(node.body)) return "it repeats a part that already repeats without limit";
  if (node.kind === "repeat" && node.max === undefined) {
    const body = unwrap(node.body);
    if (body.kind === "alt" && body.branches.some((one, index) => body.branches.slice(index + 1).some((other) => overlap(first(one), first(other))))) {
      return "it repeats a choice whose branches can start with the same character";
    }
  }
  if (node.kind === "seq") {
    for (const [index, item] of node.items.entries()) {
      if (!looseRepeat(item)) continue;
      for (const later of node.items.slice(index + 1)) {
        if (looseRepeat(later) && overlap(chars(unwrap(item)), chars(unwrap(later)))) return "two parts next to each other repeat without limit over the same characters";
        if (!nullable(later)) break;
      }
    }
  }
  for (const child of children(node)) {
    const found = backtracks(child);
    if (found) return found;
  }
  return undefined;
}

/** Why a pattern is outside A2UI v1.0's regex dialect or could backtrack catastrophically, if it is. */
export function regexProblem(pattern: string): string | undefined {
  const points = [...pattern];
  if (points.length > MAX_PATTERN) return `must be at most ${MAX_PATTERN} characters`;
  try {
    new RegExp(pattern, "u");
  } catch {
    return "is not a valid regular expression";
  }
  try {
    const why = backtracks(disjunction(new Parser(points)));
    return why ? `could run for a very long time: ${why}` : undefined;
  } catch (error) {
    if (error instanceof Unsupported) return `uses something the A2UI regex dialect does not allow: ${error.message}`;
    throw error;
  }
}
