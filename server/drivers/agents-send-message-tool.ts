import { SEND_MESSAGE_TOOL } from "../../shared/turn-progress.ts";
import type { HarnessClient } from "./agents-client.ts";
import type { ToolCallResult } from "./agents-call.ts";

export { SEND_MESSAGE_TOOL };
export const SEND_MESSAGE_MAX = 8_000;
export const SEND_MESSAGE_PATH = "/api/internal/send-message";

export async function callSendMessageTool(args: Record<string, unknown>, client: Pick<HarnessClient, "apiResponse">): Promise<ToolCallResult> {
  if (typeof args.end_turn !== "boolean") return { text: "Not sent: end_turn is required, true on your last bubble this turn and false otherwise.", isError: true };
  const { ok, body } = await client.apiResponse(SEND_MESSAGE_PATH, { method: "POST", body: JSON.stringify({ text: args.text, end_turn: args.end_turn, ...(args.to === "dm" ? { to: "dm" } : {}) }) });
  if (!ok) return { text: String(body.error ?? "Not sent: the chat did not answer."), isError: true };
  return { text: String(body.text ?? ""), ...(body.isError === true ? { isError: true } : {}) };
}

export const SEND_MESSAGE_TOOL_DEFINITION = {
  name: SEND_MESSAGE_TOOL,
  description: "Post one chat bubble to the person in this chat: the only way your words reach them here. Markdown, up to 8,000 characters.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      text: { type: "string", minLength: 1, maxLength: SEND_MESSAGE_MAX },
      end_turn: { type: "boolean", description: "true ends the turn: send it after any call it reports on; an ack may carry it when you'll only wait after starting the work; false while more follows." },
      to: { type: "string", enum: ["dm"], description: "Group rooms only: \"dm\" sends this bubble privately to your own person instead of to everyone in the room." },
    },
    required: ["text", "end_turn"],
  },
};
