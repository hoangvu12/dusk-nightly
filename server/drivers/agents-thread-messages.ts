import type { Json } from "./agents-client.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { CatalogProfile } from "./agents-catalog-profile.ts";

export const MESSAGE_THREAD_TOOL = "message_thread";

const MESSAGE_THREAD_TOOL_DEFINITION = {
  name: MESSAGE_THREAD_TOOL,
  description: "Send a message to a thread in your family on another device: a thread you started there (start_thread with device), the thread that started you, or a sibling (another thread it started). A running thread reads it when its current turn ends; a finished one starts a new turn, whose result reaches its starter as before. Any other thread is refused.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      thread_id: { type: "string", description: "The thread's id, from start_thread, list_threads or a message it sent you." },
      message: { type: "string", minLength: 1, maxLength: 100_000 },
    },
    required: ["thread_id", "message"],
  },
};

export function withThreadMessages<T>(profile: Pick<CatalogProfile, "devices">, tools: readonly T[]): Array<T | typeof MESSAGE_THREAD_TOOL_DEFINITION> {
  return profile.devices === true ? [...tools, MESSAGE_THREAD_TOOL_DEFINITION] : [...tools];
}

export async function callMessageThread(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const { ok, body } = await context.client.apiResponse("/api/internal/thread-messages", { method: "POST", body: JSON.stringify({ thread_id: args.thread_id, message: args.message }) });
  if (!ok) return { text: `Couldn't send that message: ${String(body.error ?? "unknown reason")}`, isError: true };
  const to = `${String(body.label)} on ${String(body.device)}`;
  return { text: body.running === true ? `Sent to ${to}. It is running, so it reads this when its current turn ends.` : `Sent to ${to}. It was not running, so this starts a new turn there.` };
}
