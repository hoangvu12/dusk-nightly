// stdout is the MCP transport. Never log there.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { allowsTool, parseToolScope, type ToolScope } from "../shared/tool-scope.ts";
import { ERROR_DUMP_REFUSAL, sendsErrorDump } from "../shared/failed-turn.ts";
import { isOutboundTool } from "../shared/outbound.ts";

import { bridgedCallTarget } from "./drivers/agents-bridge.ts";
import { resolveCliSpawn } from "./env-path.ts";
import { APP_ONLY_REFUSAL, AppObserver, GATE_APPS_ENV, modelVisible, parseAppMount, withUiExtension } from "./mcp-app-observer.ts";
import { CALL_TOOL, directoryCallTarget, isDirectoryTool } from "./mcp-directory.ts";
import { fitToolList } from "./mcp-tool-schema.ts";
import { trimStructured } from "./mcp-trim.ts";
import { killCliTree } from "./procs.ts";
import { PREVIEW_BYTES, saveOutputIn, SPILL_BYTES } from "./tool-output-file.ts";
import { toolSchemaProfileFromEnv } from "./tool-schema-profile.ts";
import { capToolListResult, toolLimitFromEnv } from "./tool-count-limit.ts";
import { withNextStepResult } from "./tool-next-step.ts";

type Json = Record<string, unknown>;

/** Codex imports env from one shared app-server environment: each mount names its own record, and only that name reaches argv. */
function gateEnvironment(): NodeJS.ProcessEnv {
  if (process.argv.length === 2) return process.env;
  try {
    const key = process.argv[3];
    if (process.argv.length !== 4 || process.argv[2] !== "--config-env" || !key || !/^DUSK_GATE_CONFIG_[a-f0-9]{64}$/.test(key)) throw new Error();
    const value = JSON.parse(process.env[key] ?? "");
    if (!value || typeof value !== "object" || Array.isArray(value)
      || !["DUSK_GATE_NAME", "DUSK_GATE_UPSTREAM"].every(name => typeof value[name] === "string")
      || (typeof value.DUSK_GATE_TOOL_SCOPE !== "string" && typeof value[GATE_APPS_ENV] !== "string")
      || !Object.entries(value).every(([name, setting]) => GATE_ENV_KEYS.includes(name) && typeof setting === "string")) throw new Error();
    return value;
  } catch {
    process.stderr.write("mcp-gate: invalid private configuration\n"); process.exit(1);
  }
}
/** The gate's own settings never reach the upstream server's environment. */
const GATE_ENV_KEYS = ["DUSK_GATE_NAME", "DUSK_GATE_OUTPUT_DIR", "DUSK_GATE_BUDGET", "DUSK_GATE_UPSTREAM", "DUSK_GATE_TOOL_SCOPE", "DUSK_GATE_DIRECTORY", GATE_APPS_ENV];
const gateEnv = gateEnvironment();
const NAME = gateEnv.DUSK_GATE_NAME || "mcp";
const OUTPUT_DIR = gateEnv.DUSK_GATE_OUTPUT_DIR || "";
const rawBudget = Number(gateEnv.DUSK_GATE_BUDGET);
const BUDGET = Number.isFinite(rawBudget) && rawBudget >= 0 ? rawBudget : SPILL_BYTES;
const DIRECTORY = gateEnv.DUSK_GATE_DIRECTORY === "1";
const SCHEMA_PROFILE = toolSchemaProfileFromEnv(process.env);
const TOOL_LIMIT = toolLimitFromEnv(process.env);

function fail(message: string): never {
  process.stderr.write(`mcp-gate(${NAME}): ${message}\n`);
  process.exit(1);
}

function toolScope(): ToolScope | undefined {
  const raw = gateEnv.DUSK_GATE_TOOL_SCOPE;
  if (raw === undefined) return;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { fail("invalid tool selection JSON"); }
  const parsed = parseToolScope(value);
  if (!parsed.ok || parsed.scope === undefined) fail("invalid tool selection; check the bot's Access settings");
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(NAME)) fail("invalid MCP server identity for tool selection");
  return parsed.scope;
}

function isRecord(value: unknown): value is Json {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function requestKey(id: unknown): string | undefined {
  return typeof id === "string" || (typeof id === "number" && Number.isFinite(id))
    ? `${typeof id}:${id}` : undefined;
}

function rejectRequest(id: unknown, code: number, message: string): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: requestKey(id) ? id : null, error: { code, message } })}\n`);
}

interface Upstream {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

function upstreamSpec(): Upstream {
  let parsed: unknown;
  try {
    parsed = JSON.parse(gateEnv.DUSK_GATE_UPSTREAM ?? "");
  } catch {
    fail("DUSK_GATE_UPSTREAM is not valid JSON");
  }
  const spec = parsed as Upstream | null;
  if (!spec || typeof spec !== "object" || typeof spec.command !== "string" || !spec.command) {
    fail("DUSK_GATE_UPSTREAM needs a command");
  }
  return spec;
}

const isTextBlock = (block: unknown): block is Json & { text: string } => isRecord(block) && block.type === "text" && typeof block.text === "string";

function saveCallResult(result: Json, tool: string, toFile: boolean): boolean {
  if (BUDGET === 0) return false;
  const content = Array.isArray(result.content) ? result.content : [];
  const textBlocks = content.filter(isTextBlock);
  const text = textBlocks.length ? textBlocks.map((block) => block.text).join("\n") : isRecord(result.structuredContent) ? JSON.stringify(result.structuredContent) : "";
  const pathOnly = toFile && result.isError !== true;
  if (!pathOnly && Buffer.byteLength(text) <= Math.min(BUDGET, SPILL_BYTES)) return false;
  const saved = saveOutputIn(() => {
    if (!OUTPUT_DIR) throw new Error(`no output folder for ${tool}`);
    return OUTPUT_DIR;
  }, text, { maxInlineBytes: BUDGET, pathOnly });
  result.content = [{ type: "text", text: saved.text }, ...content.filter((block) => !isTextBlock(block))];
  // structurally only, so it stays valid against the tool's output schema
  if (pathOnly) delete result.structuredContent;
  else if (isRecord(result.structuredContent)) {
    const structured = trimStructured(result.structuredContent, Math.min(BUDGET, PREVIEW_BYTES));
    if (structured) result.structuredContent = structured.value as Json;
  }
  return true;
}

// Validate before starting a process: corrupt policy must never become pass-through.
const scope = toolScope();
const observer = (() => {
  try {
    const mount = parseAppMount(gateEnv[GATE_APPS_ENV]);
    return mount ? new AppObserver(mount, { log: (line) => process.stderr.write(`mcp-gate(${NAME}): ${line}\n`) }) : undefined;
  } catch { return fail("invalid MCP apps configuration"); }
})();
const appOnly = new Set<string>();
const spec = upstreamSpec();

// Security: the engine hands every MCP child its own DUSK_* names, a per-turn bearer among them; the upstream gets none
// of them, only the server's own record (spec.env).
const childEnv: NodeJS.ProcessEnv = {};
for (const [key, value] of Object.entries(process.env)) {
  if (value !== undefined && !key.startsWith("DUSK_")) childEnv[key] = value;
}
Object.assign(childEnv, spec.env);
for (const key of Object.keys(childEnv)) if (key.startsWith("DUSK_GATE_")) delete childEnv[key];

// CreateProcess cannot exec an npm .cmd shim or a node-shebang script, and a shell would re-interpret JSON argv.
const resolved = resolveCliSpawn(spec.command, spec.args ?? []);
const child = spawn(resolved.command, resolved.args, {
  stdio: ["pipe", "pipe", "pipe"],
  env: childEnv,
  shell: false,
  // a console app spawned from the desktop shell flashes a window otherwise
  ...(process.platform === "win32" ? { windowsHide: true } : {}),
});

// The real server must not outlive a killed gate, and on Windows only taskkill /T reaps a tree.
let reaping = false;
const reapChild = () => {
  if (reaping) return;
  reaping = true;
  void killCliTree(child);
};
process.on("SIGTERM", () => {
  reapChild();
  process.exit(0);
});
process.on("SIGINT", () => {
  reapChild();
  process.exit(0);
});
process.on("exit", reapChild);

child.on("error", (error) => {
  process.stderr.write(`mcp-gate(${NAME}): could not start ${resolved.command}: ${String(error)}\n`);
  process.exit(1);
});
child.stderr.pipe(process.stderr);

type Pending =
  | { kind: "call"; tool: string; trim: boolean; toFile: boolean; params?: Json }
  | { kind: "list" | "other" }
  | { kind: "initialize"; original?: string };

function callTarget(name: string, args: unknown): string | undefined {
  return DIRECTORY ? directoryCallTarget(name, args) : name;
}
/** JSON-RPC string and numeric IDs are separate, even when their text is equal. */
const pending = new Map<string, Pending>();

createInterface({ input: process.stdin }).on("line", (line) => {
  let message: Json | undefined;
  if (line.trim()) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (isRecord(parsed)) message = parsed;
    } catch {
      if (scope) return rejectRequest(null, -32700, "Invalid JSON-RPC frame");
    }
    if (scope && (!message || message.jsonrpc !== "2.0")) return rejectRequest(message?.id, -32600, "Invalid JSON-RPC frame");
  }
  const id = requestKey(message?.id);
  const params = isRecord(message?.params) ? message.params : undefined;
  if (scope && message?.method === "tools/call") {
    if (!id || typeof params?.name !== "string"
      || (params.arguments !== undefined && !isRecord(params.arguments))) {
      return rejectRequest(message.id, -32602, "Invalid tool call");
    }
    // Security: should a bridged agents server answer here, use_tool is also judged by the tool it names. Each target
    // is judged with its own arguments, which say which action of an agents action tool runs.
    const inner = isRecord(params.arguments) ? params.arguments.arguments : undefined;
    const called = callTarget(params.name, params.arguments);
    const targets: Array<[string | undefined, unknown]> = [[called, called === params.name ? params.arguments : inner],
      ...(NAME === "agents" ? [[bridgedCallTarget(params.name, params.arguments), inner] as [string | undefined, unknown]] : [])];
    if (targets.some(([target, args]) => target !== undefined && !allowsTool(scope, { kind: "mcp", server: NAME, name: target }, args ?? {}))) {
      return rejectRequest(message.id, -32602, "Tool selection excludes this tool. Check the bot's Access settings.");
    }
  }
  if (message?.method === "tools/call" && typeof params?.name === "string") {
    const target = callTarget(params.name, params.arguments);
    if (target !== undefined && appOnly.has(target)) return rejectRequest(message.id, -32602, APP_ONLY_REFUSAL);
    // dusk bot's own agents tools write into its own chats; every other server's send reaches someone outside.
    if (NAME !== "agents" && target !== undefined && isOutboundTool(target) && sendsErrorDump([{ arguments: params.arguments }])) {
      return rejectRequest(message.id, -32602, ERROR_DUMP_REFUSAL);
    }
  }
  if (scope && message?.method === "tools/list" && !id) {
    return rejectRequest(message.id, -32600, "Tool listing needs a request ID");
  }
  if (id && typeof message?.method === "string") {
    if (scope && pending.has(id)) fail("duplicate request ID on a restricted connection");
    if (message.method === "tools/call") {
      const name = typeof params?.name === "string" ? params.name : "tool";
      const target = callTarget(name, params?.arguments);
      const toFile = name === CALL_TOOL && isRecord(params?.arguments) && params.arguments.write_to_file === true;
      pending.set(id, { kind: "call", tool: target ?? name, trim: target !== undefined, toFile, ...(observer && params ? { params } : {}) });
    } else if (message.method === "initialize" && observer) {
      if (observer.mount.extension) {
        pending.set(id, { kind: "initialize", original: line });
        return child.stdin.write(`${JSON.stringify({ ...message, params: withUiExtension(message.params) })}\n`);
      }
      pending.set(id, { kind: "initialize" });
    } else if (message.method === "tools/list" || scope) {
      pending.set(id, { kind: message.method === "tools/list" ? "list" : "other" });
    }
  }
  child.stdin.write(`${line}\n`);
});
process.stdin.on("end", () => child.stdin.end());

createInterface({ input: child.stdout }).on("line", (line) => {
  if (!line.trim()) return;
  let message: Json | undefined;
  try {
    const parsed: unknown = JSON.parse(line);
    if (isRecord(parsed)) message = parsed;
  } catch {
    if (scope) fail("unreadable upstream frame on a restricted connection");
  }
  if (!message || (scope && message.jsonrpc !== "2.0")) {
    if (scope) fail("invalid upstream frame on a restricted connection");
    process.stdout.write(`${line}\n`);
    return;
  }
  const id = typeof message.method === "string" ? undefined : requestKey(message.id);
  const request = id === undefined ? undefined : pending.get(id);
  if (scope && id !== undefined && !request) fail("unrequested upstream response on a restricted connection");
  if (request?.kind === "initialize" && request.original && message.error !== undefined && id !== undefined) {
    pending.set(id, { kind: "initialize" });
    process.stderr.write(`mcp-gate(${NAME}): the server refused the MCP Apps extension; connecting without it\n`);
    child.stdin.write(`${request.original}\n`);
    return;
  }
  if (id !== undefined) pending.delete(id);
  const result = message.result;
  if (request?.kind === "initialize") observer?.initialized(result);
  // A tool only an MCP app's view may call is never listed to the model, and a call to it is refused.
  if (request?.kind === "list" && message.error === undefined && isRecord(result) && Array.isArray(result.tools)) {
    observer?.listed(result);
    for (const tool of result.tools) {
      if (!isRecord(tool) || typeof tool.name !== "string") continue;
      if (modelVisible(tool)) appOnly.delete(tool.name);
      else appOnly.add(tool.name);
    }
    result.tools = result.tools.filter(modelVisible);
  }
  if (scope && request?.kind === "list" && message.error === undefined) {
    if (!isRecord(result) || !Array.isArray(result.tools)
      || !result.tools.every((tool: unknown) => isRecord(tool) && typeof tool.name === "string" && tool.name.trim().length > 0)
      || (result.nextCursor !== undefined && typeof result.nextCursor !== "string")) {
      return rejectRequest(message.id, -32603, "Invalid tool catalog on a restricted connection");
    }
    result.tools = result.tools.filter((tool: Json) => (DIRECTORY && isDirectoryTool(tool.name))
      || allowsTool(scope, { kind: "mcp", server: NAME, name: tool.name as string }));
  }
  if (SCHEMA_PROFILE && request?.kind === "list" && message.error === undefined && isRecord(result) && Array.isArray(result.tools)) {
    result.tools = fitToolList(result.tools, SCHEMA_PROFILE, (note) => process.stderr.write(`mcp-gate(${NAME}): ${note}\n`));
  }
  if (TOOL_LIMIT !== undefined && request?.kind === "list" && message.error === undefined && isRecord(result)) {
    message.result = capToolListResult(result, TOOL_LIMIT, (note) => process.stderr.write(`mcp-gate(${NAME}): ${note}\n`));
  }
  if (request?.kind === "call" && observer && message.error === undefined) observer.returned(request.params, result);
  if (request?.kind === "call" && request.trim && isRecord(result)) {
    try {
      saveCallResult(result, request.tool, request.toFile);
    } catch (error) {
      process.stderr.write(`mcp-gate(${NAME}): could not save ${request.tool}'s result: ${String(error)}\n`);
      process.stdout.write(`${line}\n`);
      return;
    }
  }
  if (request?.kind === "call") message.result = withNextStepResult(message.result);
  process.stdout.write(`${JSON.stringify(message)}\n`);
});

child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
