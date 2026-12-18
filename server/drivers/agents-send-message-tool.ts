import { SEND_MESSAGE_TOOL } from "../../shared/turn-progress.ts";
import type { HarnessClient } from "./agents-client.ts";
import type { ToolCallResult } from "./agents-call.ts";

export { SEND_MESSAGE_TOOL };
export const SEND_MESSAGE_MAX = 8_000;
export const SEND_MESSAGE_PATH = "/api/internal/send-message";

export async function callSendMessageTool(args: Record<string, unknown>, client: Pick<HarnessClient, "apiResponse">): Promise<ToolCallResult> {
  const { ok, body } = await client.apiResponse(SEND_MESSAGE_PATH, { method: "POST", body: JSON.stringify({ text: args.text, end_turn: args.end_turn === true }) });
  if (!ok) return { text: String(body.error ?? "Not sent: the chat did not answer."), isError: true };
  return { text: String(body.text ?? ""), ...(body.isError === true ? { isError: true } : {}) };
}

export const SEND_MESSAGE_TOOL_DEFINITION = {
  name: SEND_MESSAGE_TOOL,
  description: "Post one chat bubble to the person: the only way your words reach them. Markdown, up to 8,000 characters.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      text: { type: "string", minLength: 1, maxLength: SEND_MESSAGE_MAX },
      end_turn: { type: "boolean", description: "true on your last bubble: your turn ends with it. Leave it off an ack or progress line." },
    },
    required: ["text"],
  },
};
