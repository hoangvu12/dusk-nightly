export const ALLOW_MARK = "test-pattern-allowed:";

export const PATTERNS = {
  markup: {
    name: "markup or class-name assertion",
    find: /\bclass(?:Name)?=\\?["'`]|\.className\b(?!\s*=[^=])|classList\.contains\(|getAttribute\(\s*["']class["']\s*\)/g,
    fix: "assert what the person gets: textContent, a role or aria-* attribute, or a data-* state the component sets",
  },
  source: {
    name: "read of production source text",
    find: /readFile(?:Sync)?\([^\n]*["'`][^"'`\n]*\.tsx?["'`]|\.endsWith\(\s*["']\.tsx?["']\s*\)|\?raw["']/g,
    fix: "import the module and call it, or drive it through its route or component; a rule about the whole tree is a ratchet in scripts/testing/",
  },
  fake: {
    name: "fake of React or of our own module",
    find: /vi\.(?:do)?[mM]ock\(\s*["'](?:react(?:-dom)?(?:\/[^"']*)?|\.{1,2}\/[^"']*|@\/[^"']*)["']/g,
    fix: "render the real component with real React and fake only the edge it talks across: vi.stubGlobal(\"fetch\", …) for /api, a fake CLI or server from server/testing/, vi.useFakeTimers() for time",
  },
  spy: {
    name: "spy on our own code",
    find: /vi\.spyOn\(\s*([A-Za-z_$][\w$]*)([^,\n]*),\s*["'`]?([\w$]*)/g,
    fix: "assert the result or the state a caller reads back; to make a dependency fail, pass a fake in or fake the edge (fetch, the file system, a CLI), not a function of ours",
  },
} as const;

export type PatternKey = keyof typeof PATTERNS;
export type PatternCounts = Partial<Record<PatternKey, number>>;
export type PatternLines = Partial<Record<PatternKey, number[]>>;

const PLATFORM = new Set([
  "console", "process", "globalThis", "window", "document", "navigator", "location", "history", "screen", "localStorage",
  "sessionStorage", "performance", "crypto", "Date", "Math", "JSON", "Intl", "Promise", "Object", "Array", "Reflect", "URL",
  "AbortSignal", "EventTarget", "Node", "Element",
]);

function packageImports(text: string): Set<string> {
  const names = new Set<string>();
  for (const [, clause, from] of text.matchAll(/import\s+(?!type\b)([^"';]+?)\s+from\s+["']([^"']+)["']/g)) {
    if (from!.startsWith(".") || from!.startsWith("@/") || from!.startsWith("/")) continue;
    for (const name of clause!.replace(/\*\s+as\s+/, "").replace(/[{}]/g, "").split(",")) {
      const local = name.trim().split(/\s+as\s+/).at(-1)!.trim();
      if (local && local !== "type") names.add(local);
    }
  }
  return names;
}

const DOM_METHODS = new Set([
  "getBoundingClientRect", "getClientRects", "scrollIntoView", "scrollTo", "scrollBy", "focus", "blur", "click", "play", "pause",
  "setPointerCapture", "releasePointerCapture", "hasPointerCapture", "requestFullscreen", "animate", "getContext", "showModal",
]);

function ownSpy(target: string, rest: string, method: string, fromPackages: Set<string>): boolean {
  if (PLATFORM.has(target) || /^HTML\w*Element$/.test(target) || fromPackages.has(target) || DOM_METHODS.has(method)) return false;
  return !/fake/i.test(`${target}${rest}`);
}

export function patternLines(text: string): PatternLines {
  const fromPackages = packageImports(text);
  const lines = text.split("\n");
  const lineOf = (index: number) => text.slice(0, index).split("\n").length;
  const allowed = (line: number) => lines[line - 1]!.includes(`${ALLOW_MARK} `);
  const found: PatternLines = {};
  for (const key of Object.keys(PATTERNS) as PatternKey[]) {
    const hits = [...text.matchAll(PATTERNS[key].find)]
      .filter((match) => key !== "spy" || ownSpy(match[1]!, match[2]!, match[3]!, fromPackages))
      .map((match) => lineOf(match.index))
      .filter((line) => !allowed(line));
    if (hits.length) found[key] = hits;
  }
  return found;
}

export const isTestFile = (file: string) => /\.test\.(ts|tsx|mjs)$/.test(file);
