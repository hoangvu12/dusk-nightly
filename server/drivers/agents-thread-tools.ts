import type { Json } from "./agents-client.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";

export const ENGINE_IDS = "Valid ids: instance ids from list_engines, model ids from list_models; not an engine CLI's own model names.";

export const THREAD_TOOL_DEFINITIONS = [
  {
    name: "start_thread",
    description:
      "Open a thread of your own under this conversation and hand it work: one conversation with its own history and its own run, working apart from this one, on this conversation's engine or another one (model_selection). Use it when separate or parallel work helps: one thread per independent job (one review per pull request), or another engine for part of the work. Its result comes back into this conversation and resumes you, so after starting threads end your turn instead of waiting. The title names the thread, so make it short and specific, and write it as #Title when you mention it to the person; give complete instructions, since the thread will not see this conversation. A thread can open threads of its own, down to 3 levels below a top-level conversation. For a teammate, use coordinate_bots instead. If a call is refused, do not retry it: say what you still wanted started.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        title: { type: "string", description: "The thread's name: one short line, at most 80 characters, specific enough to tell it apart from the others (for example \"QA: PR #412 login fix\")." },
        message: { type: "string", description: "The complete first message of the thread: everything the run needs, since it will not see this conversation." },
        folder: { type: "string", description: "Optional: the name of one of your existing folders to file the thread under. Leave out unless the person named one." },
        model_selection: {
          type: "object",
          additionalProperties: false,
          properties: { instanceId: { type: "string", minLength: 1 }, model: { type: "string", minLength: 1 } },
          required: ["instanceId", "model"],
          description: `Optional: the engine instance and model id the thread runs on. Leave out for this conversation's model. ${ENGINE_IDS}`,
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
