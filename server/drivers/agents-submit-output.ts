import { SUBMIT_OUTPUT_TOOL } from "../runtime/output.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export async function callSubmitOutput(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  if (typeof args.json !== "string") return { text: `${SUBMIT_OUTPUT_TOOL} takes json: JSON text matching the schema the assignment gave.`, isError: true };
  const { ok, body } = await context.client.apiResponse("/api/internal/submit-output", { method: "POST", body: JSON.stringify({ json: args.json }) });
  return ok ? { text: "Result accepted." } : { text: String(body.error ?? "The result was not accepted."), isError: true };
}
