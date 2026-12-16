import { peerBrief } from "../peer-brief.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { CatalogProfile } from "./agents-catalog-profile.ts";

const PATH = "/api/internal/remote-threads";

const ON_A_DEVICE = "of your devices, by name, to run this as a new thread there on that device's helper bot, acting as you: your instructions, skills and a copy of your memory go with it, and its memory notes are saved to your memory here. Its result resumes you here. A refusal lists your devices.";
const DEVICE_PROPERTY = { type: "string", description: `Optional: another ${ON_A_DEVICE}` };
const PLAIN_PROPERTY = {
  type: "boolean",
  description: "With device: true sends only the message, without your instructions, skills or memory. Use it for many threads at once that need no persona.",
};
const START_THREAD_ON_A_DEVICE = " With device, the thread runs on another of your devices instead, from any conversation, and its result resumes you.";
const COORDINATE_ON_A_DEVICE = { type: "string", description: "Run each named teammate's work on this other device, with its own instructions and memory." };
const START_THREAD_ELSEWHERE = {
  description: "Start a thread on another of your devices: one conversation with its own history and its own run, working apart from this conversation; its result resumes you here. The title names the thread, so make it short and specific, and write it as #Title when you mention it to the person; give complete instructions, since the run will not see this conversation. If a call is refused, do not retry it: say what you still wanted started.",
  device: { type: "string", description: `Another ${ON_A_DEVICE}` },
};

type CatalogTool = { name: string; description: string; inputSchema: { properties: Record<string, unknown>; required?: readonly string[] } };

export function withDeviceOption<T extends CatalogTool>(profile: Pick<CatalogProfile, "devices" | "room">, tools: readonly T[]): T[] {
  if (profile.devices !== true) return [...tools];
  return tools.map((tool) => {
    if (tool.name !== "start_thread" && tool.name !== "coordinate_bots") return tool;
    const properties = { ...tool.inputSchema.properties, device: DEVICE_PROPERTY, plain: PLAIN_PROPERTY };
    if (tool.name === "coordinate_bots") return { ...tool, inputSchema: { ...tool.inputSchema, properties: { ...properties, device: COORDINATE_ON_A_DEVICE } } };
    if (profile.room === true) return { ...tool, description: `${tool.description}${START_THREAD_ON_A_DEVICE}`, inputSchema: { ...tool.inputSchema, properties } };
    return { ...tool, description: START_THREAD_ELSEWHERE.description, inputSchema: {
      ...tool.inputSchema, properties: { ...properties, device: START_THREAD_ELSEWHERE.device }, required: [...(tool.inputSchema.required ?? []), "device"],
    } };
  });
}

export async function coordinateRemoteBots(device: string, ids: string[], args: Record<string, unknown>, context: ToolCallContext): Promise<ToolCallResult> {
  if (ids.length > 4 || new Set(ids).size !== ids.length) return { text: "Choose 1-4 distinct teammates.", isError: true };
  const message = String(args.message);
  const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : message.trim().split("\n")[0]!.slice(0, 80);
  const results = await Promise.all(ids.map((teammate) => callRemoteThread({ device, teammate, title, message: peerBrief(message, args), plain: args.plain === true }, context)));
  return { text: results.map((result, i) => `${ids[i]}: ${result.text}`).join("\n"), ...(results.some((result) => result.isError) ? { isError: true } : {}) };
}

export async function callRemoteThread(
  request: { device: string; teammate?: string; title: string; message: string; plain: boolean; modelSelection?: { instanceId: string; model: string } },
  context: ToolCallContext,
): Promise<ToolCallResult> {
  const { ok, body } = await context.client.apiResponse(PATH, { method: "POST", body: JSON.stringify(request) });
  if (!ok) return { text: `Couldn't start that thread: ${String(body.error ?? "unknown reason")}`, isError: true };
  const opened = `Started thread #${String(body.title)} on ${String(body.device)} [thread id: ${String(body.threadId)}].`;
  if (body.state === "failed") return { text: `${opened} It could not start there: ${String(body.error ?? "unknown reason")}.`, isError: true };
  const timing = body.state === "queued"
    ? ` This bot is running all the threads it may at once on that device, so this one waits in line (number ${Number(body.position) || 1}) and starts by itself when one ends.`
    : " It is running now.";
  return { text: `${opened}${timing} Its result resumes you here automatically: end your turn, and do not wait for it or check on it in this turn.` };
}

const STATE_WORDS: Record<string, string> = { running: "running", queued: "queued", "waiting-on-you": "waiting on the person", done: "done", failed: "failed" };

export async function remoteThreadLines(context: ToolCallContext): Promise<string[]> {
  const { ok, body } = await context.client.apiResponse(PATH);
  if (!ok) return [`(Couldn't read the threads you started on other devices: ${String(body.error ?? "unknown reason")})`];
  if (!Array.isArray(body.threads)) return [];
  return body.threads.map((row: Record<string, unknown>) => {
    const offline = row.online === false ? `, last known while ${String(row.device)} is offline` : "";
    return `- #${String(row.title)} (on device ${String(row.device)}, ${STATE_WORDS[String(row.state)] ?? String(row.state)}${offline}) [thread id: ${String(row.threadId)}]`;
  });
}
