import type { Json } from "./agents-client.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";

export const ENGINE_IDS = "Valid ids: instance ids from list_engines, model ids from list_models; not an engine CLI's own model names.";

export const THREAD_TOOL_DEFINITIONS = [
  {
    name: "start_thread",
    description:
      "Open a thread of your own under this conversation and hand it one tracked task: its own history and run, on this engine or another (model_selection). One thread per task; more on the same task goes to its thread with message_thread. Its result comes back here and resumes you: after starting threads, end your turn. Give it a short, specific title and a complete brief (goal, exact inputs, what matters to the person, how to check it, limits, what to return): the thread will not see this conversation. Threads can open threads, 3 levels deep. For a teammate, use coordinate_bots.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        title: { type: "string", description: "One short line, at most 80 characters, specific enough to tell it apart (e.g. \"QA: PR #412 login fix\")." },
        message: { type: "string", description: "Its complete first message: everything the run needs." },
        task_id: { type: "string", description: "The key of the tracked task this thread works on, from create_tracked_tasks. Left out, a task is made from the title." },
        folder: { type: "string", description: "One of your existing folders to file it under, only when the person named one." },
        skills: { type: "array", maxItems: 20, items: { type: "string" }, description: "Skills from read_skill it starts with." },
        mcp_servers: { type: "array", maxItems: 20, items: { type: "string" }, description: "MCP servers it starts with." },
        model_selection: {
          type: "object",
          additionalProperties: false,
          properties: { instanceId: { type: "string", minLength: 1 }, model: { type: "string", minLength: 1 } },
          required: ["instanceId", "model"],
          description: `Optional engine instance and model for the thread; leave out for this conversation's. ${ENGINE_IDS}`,
        },
      },
      required: ["title", "message"],
    },
  },
  {
    name: "list_engines",
    description:
      "List the AI engines on this device: each one's id (the instanceId for model_selection), its name, whether it can run now or why not (not installed, switched off, signed out), and its default model. A read: it changes nothing.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "list_models",
    description:
      "List the model ids an engine offers, default first, with their labels: pass one as model_selection.model exactly as written. A read: it changes nothing.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { engine: { type: "string", description: "An engine id from list_engines." } },
      required: ["engine"],
    },
  },
];

export async function callEngineList(name: "list_engines" | "list_models", args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const query = new URLSearchParams();
  if (typeof args.device === "string" && args.device.trim()) query.set("device", args.device.trim());
  if (name === "list_models") {
    const engine = typeof args.engine === "string" ? args.engine.trim() : "";
    if (!engine) return { text: "list_models needs engine: an id from list_engines.", isError: true };
    query.set("engine", engine);
  }
  const { ok, body } = await context.client.apiResponse(`/api/internal/engines?${query.toString()}`);
  return ok ? { text: String(body.text) } : { text: String(body.error ?? "Couldn't read the engines."), isError: true };
}
