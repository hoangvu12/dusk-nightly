import { agentToolAnnotations } from "../agent-tool-policy.ts";
import type { Json } from "./agents-client.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";

export const MESSAGE_THREAD_TOOL = "message_thread";
export const READ_THREAD_TOOL = "read_thread";
export const STOP_THREAD_TOOL = "stop_thread";

const THREAD_ID = { type: "string", description: "The thread's id, from start_thread, list_threads or a message it sent you." };

const WORKER_THREAD_TOOLS = [
  {
    name: MESSAGE_THREAD_TOOL,
    description: "Follow up with a thread you started with start_thread, or one those started, on any device: a follow-up or a correction. A thread that is not running starts a turn with it; a running one takes it at its next step, or when its turn ends if its engine can't take it mid-turn; one waiting on a question it asked takes it as the answer (approvals stay the person's). From a thread started on another device it also reaches the thread that started you and your siblings. Any other thread is refused.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { thread_id: THREAD_ID, message: { type: "string", minLength: 1, maxLength: 100_000 } },
      required: ["thread_id", "message"],
    },
  },
  {
    name: READ_THREAD_TOOL,
    description: "Read a thread you started (or one those started), or opened on a teammate on another device: its replies and steps with times, oldest first, 16,000 characters a page. Never answer from earlier messages or your prompt.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        thread_id: THREAD_ID,
        since: { type: "string", description: "Optional: a message id read_thread showed; only what came after it." },
        offset: { type: "integer", minimum: 0, description: "Optional: the character offset a page's notice gives for the next page." },
      },
      required: ["thread_id"],
    },
  },
  {
    name: STOP_THREAD_TOOL,
    description: "Stop a thread you started, or one those started, on any device; message_thread restarts it. all: true stops every thread and teammate hand-off this chat started, and theirs. When the person asks you to stop work in progress, call that first, or stop just the thread of a job they name.",
    inputSchema: { type: "object", additionalProperties: false, properties: { thread_id: { type: "string", description: "From start_thread or list_threads." }, all: { type: "boolean" } } },
  },
].map((tool) => {
  const annotations = agentToolAnnotations(tool.name);
  return annotations ? { ...tool, annotations } : tool;
});

export function withWorkerThreadTools<T extends { name: string }>(tools: readonly T[]): Array<T | typeof WORKER_THREAD_TOOLS[number]> {
  return tools.flatMap((tool) => (tool.name === "start_thread" ? [tool, ...WORKER_THREAD_TOOLS] : [tool]));
}

export async function callMessageThread(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const { ok, body } = await context.client.apiResponse("/api/internal/thread-messages", { method: "POST", body: JSON.stringify({ thread_id: args.thread_id, message: args.message }) });
  if (!ok) return { text: `Couldn't send that message: ${String(body.error ?? "unknown reason")}`, isError: true };
  if (typeof body.text === "string") return { text: body.text };
  const to = `${String(body.label)} on ${String(body.device)}`;
  return { text: body.running === true ? `Sent to ${to}. It is running, so it reads this when its current turn ends.` : `Sent to ${to}. It was not running, so this starts a new turn there.` };
}

export async function callWorkerThread(action: "read" | "stop", args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const { ok, body } = await context.client.apiResponse("/api/internal/worker-threads", { method: "POST", body: JSON.stringify({ action, thread_id: args.thread_id, all: args.all, since: args.since, offset: args.offset }) });
  if (!ok) return { text: `Couldn't ${action} that thread: ${String(body.error ?? "unknown reason")}`, isError: true };
  return { text: String(body.text) };
}
