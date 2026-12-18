import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const DUSK_MANAGE_PATH = "/api/internal/dusk-manage";
export const DUSK_ACTION_PATH = "/api/internal/dusk-action";
export const MANAGE_TOOL_NAMES: ReadonlySet<string> = new Set(["manage_dusk", "dusk_action"]);

export async function callManageTool(name: string, args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const [path, body] = name === "dusk_action" ? [DUSK_ACTION_PATH, args] : [DUSK_MANAGE_PATH, {}];
  const { ok, body: answer } = await context.client.apiResponse(path, { method: "POST", body: JSON.stringify(body) });
  return ok ? { text: String(answer.text ?? "Done.") } : { text: String(answer.error ?? "That could not be done."), isError: true };
}

export const MANAGE_TOOL_DEFINITIONS = [
  {
    name: "manage_dusk",
    description: "The app's settings: default model, new bots, language, memory and more. Change them with dusk_action.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "dusk_action",
    description:
      "Do anything the person can do in the dusk app, as them: search for the Action in a few words, then call it by id with its input. Everyday Actions apply at once; risky ones show the person a card and wait for their answer. Answering cards, typing secrets, purchases and live screens stay theirs. A bot or thread on another device is reached by its id; device sends any other Action to that device.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        search: { type: "string", description: "Words for what to do, e.g. rename thread." },
        action: { type: "string", description: "An Action id from search." },
        input: { type: "object", description: "The Action's input fields, the ids in its path included." },
        device: { type: "string", description: "Optional: a device's name or id." },
      },
    },
  },
];
