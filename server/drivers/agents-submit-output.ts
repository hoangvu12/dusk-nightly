import { SUBMIT_OUTPUT_TOOL } from "../runtime/output.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const SUBMIT_OUTPUT_DEFINITION = {
  name: SUBMIT_OUTPUT_TOOL,
  description: "When your assignment gave an output schema, return your result: json is JSON text matching it. If rejected, fix what it names and call again.",
  inputSchema: { type: "object", additionalProperties: false, properties: {
    json: { type: "string", maxLength: 200000 },
  }, required: ["json"] },
};

export async function callSubmitOutput(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  if (typeof args.json !== "string") return { text: `${SUBMIT_OUTPUT_TOOL} takes json: JSON text matching the schema the assignment gave.`, isError: true };
  const { ok, body } = await context.client.apiResponse("/api/internal/submit-output", { method: "POST", body: JSON.stringify({ json: args.json }) });
  return ok ? { text: "Result accepted." } : { text: String(body.error ?? "The result was not accepted."), isError: true };
}
