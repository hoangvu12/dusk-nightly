import { ago, isoSecond, lastSeen } from "../../shared/device-link.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { CatalogProfile } from "./agents-catalog-profile.ts";

const PATH = "/api/internal/remote-threads";
const WAIT_ON_DEVICE = "Nothing was sent: mode \"wait\" does not reach another device. Send it again without mode; its result resumes you here.";

const ON_A_DEVICE = "of your devices, by name, to run this as a new thread there on that device's helper bot, acting as you: your instructions, skills and a copy of your memory go with it, and its memory notes are saved to your memory here. Its result resumes you here. A refusal lists your devices.";
const DEVICE_PROPERTY = { type: "string", description: `Optional: another ${ON_A_DEVICE} This device's own name runs it here, as without device.` };
const PLAIN_PROPERTY = {
  type: "boolean",
  description: "With device: true sends only the message, without your instructions, skills or memory. Use it for many threads at once that need no persona.",
};
const LIST_ON_A_DEVICE = { type: "string", description: "Optional: another of your devices, by name, for its own list: what a thread started there accepts." };
const START_THREAD_ON_A_DEVICE = " With device, the thread runs on another of your devices instead, and its result resumes you the same way.";
const COORDINATE_ON_A_DEVICE = { type: "string", description: "Run each named teammate's work on this other device, with its own instructions and memory." };

type CatalogTool = { name: string; description: string; inputSchema: { properties: Record<string, unknown>; required?: readonly string[] } };

export function withDeviceOption<T extends CatalogTool>(profile: Pick<CatalogProfile, "devices">, tools: readonly T[]): T[] {
  if (profile.devices !== true) return [...tools];
  return tools.map((tool) => {
    if (tool.name === "list_engines" || tool.name === "list_models") return { ...tool, inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, device: LIST_ON_A_DEVICE } } };
    if (tool.name !== "start_thread" && tool.name !== "coordinate_bots") return tool;
    const properties = { ...tool.inputSchema.properties, device: DEVICE_PROPERTY, plain: PLAIN_PROPERTY };
    if (tool.name === "coordinate_bots") return { ...tool, inputSchema: { ...tool.inputSchema, properties: { ...properties, device: COORDINATE_ON_A_DEVICE } } };
    return { ...tool, description: `${tool.description}${START_THREAD_ON_A_DEVICE}`, inputSchema: { ...tool.inputSchema, properties } };
  });
}

export async function coordinateRemoteBots(device: string, ids: string[], args: Record<string, unknown>, brief: string, context: ToolCallContext): Promise<ToolCallResult> {
  if (ids.length > 4 || new Set(ids).size !== ids.length) return { text: "Choose 1-4 distinct teammates.", isError: true };
  if (args.mode === "wait") return { text: WAIT_ON_DEVICE, isError: true };
  const message = String(args.message);
  const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : message.trim().split("\n")[0]!.slice(0, 80);
  const results = (await Promise.all(ids.map((teammate) => callRemoteThread({ device, teammate, title, message: brief, plain: args.plain === true }, context))))
    .map((result) => "here" in result ? { text: `${result.here} is this device: leave device out to coordinate here.`, isError: true } : result);
  return { text: results.map((result, i) => `${ids[i]}: ${result.text}`).join("\n"), ...(results.some((result) => result.isError) ? { isError: true } : {}) };
}

export async function callRemoteThread(
  request: { device: string; teammate?: string; title: string; message: string; plain: boolean; modelSelection?: { instanceId: string; model: string } },
  context: ToolCallContext,
): Promise<ToolCallResult | { here: string }> {
  const { ok, body } = await context.client.apiResponse(PATH, { method: "POST", body: JSON.stringify(request) });
  if (!ok) return { text: `Couldn't start that thread: ${String(body.error ?? "unknown reason")}`, isError: true };
  if (body.here === true) return { here: String(body.device) };
  const opened = `Started thread #${String(body.title)} on ${String(body.device)} [thread id: ${String(body.threadId)}].`;
  const warning = typeof body.warning === "string" ? `\n${body.warning}` : "";
  if (body.state === "failed") return { text: `${opened} It could not start there: ${String(body.error ?? "unknown reason")}.${warning}`, isError: true };
  const timing = body.state === "queued"
    ? ` This bot is running all the threads it may at once on that device, so this one waits in line (number ${Number(body.position) || 1}) and starts by itself when one ends.`
    : " It is running now.";
  return { text: `${opened}${timing} Its result wakes you here when it ends. Do not wait on it or poll it; continue other work, and end your turn when none is left.${warning}` };
}

const STATE_WORDS: Record<string, string> = { running: "running", queued: "queued", "waiting-on-you": "waiting on the person", done: "done", failed: "failed", idle: "idle", closed: "closed" };

export function threadState(row: Record<string, unknown>): string {
  const state = STATE_WORDS[String(row.state)] ?? String(row.state);
  const at = (key: string) => (typeof row[key] === "number" ? row[key] : undefined);
  const knownAt = at("knownAt"), since = at("since"), last = at("lastActivityAt");
  if (knownAt !== undefined) return `last known ${state} ${lastSeen(isoSecond(knownAt), Date.now(), "as of")}${typeof row.offline === "string" ? `; ${row.offline}` : ""}`;
  return `${state}${since !== undefined ? ` since ${ago(since)}` : ""}${last !== undefined ? `, last activity ${ago(last)}` : ""}`;
}

export async function remoteThreadLines(context: ToolCallContext): Promise<string[]> {
  const { ok, body } = await context.client.apiResponse(PATH);
  if (!ok) return [`(Couldn't read the threads you started on other devices: ${String(body.error ?? "unknown reason")})`];
  if (!Array.isArray(body.threads)) return [];
  return body.threads.map((row: Record<string, unknown>) => `- #${String(row.title)} (on device ${String(row.device)}, ${threadState(row)}) [thread id: ${String(row.threadId)}]`);
}

export function awayThreadLines(rows: readonly Record<string, unknown>[]): string[] {
  return rows.map((row) => `- #${String(row.title)} (on @${String(row.botName)} on ${String(row.device)}, ${threadState(row)}) [thread id: ${String(row.threadId)}]`);
}
