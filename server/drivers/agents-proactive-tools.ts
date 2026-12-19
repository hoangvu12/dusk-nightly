import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const PROACTIVE_TOOL_NAMES: ReadonlySet<string> = new Set(["tell_me_about", "commitment"]);

export async function callProactiveTool(name: string, args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const { ok, body } = await context.client.apiResponse("/api/internal/proactive", { method: "POST", body: JSON.stringify({ tool: name, ...args }) });
  return ok ? { text: String(body.text ?? "Saved.") } : { text: String(body.error ?? "Not saved."), isError: true };
}

export const PROACTIVE_TOOL_DEFINITIONS = [
  {
    name: "tell_me_about",
    description: "Save what the person wants to hear about without asking, in their words: rule tell (bring it up), never (don't), or quiet (hours with no messages, two times in text, \"21:30 to 08:00\"). Suggestions, the day watch and every routine read it. Only from the person's own message.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        rule: { type: "string", enum: ["tell", "never", "quiet"] },
        text: { type: "string", minLength: 1, maxLength: 300 },
      },
      required: ["rule", "text"],
    },
  },
  {
    name: "commitment",
    description: "Track an explicit promise to or from someone, in the person's words: text, who is waiting or owes it, and due when there is a date. done with the text as saved closes it. The day watch and their automations read these.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        text: { type: "string", minLength: 1, maxLength: 300 },
        who: { type: "string", maxLength: 120, description: "\"Asha is waiting\", \"Iberia owes me\"." },
        due: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
        done: { type: "boolean", description: "Closes the open commitment with this text." },
      },
      required: ["text"],
    },
  },
];
