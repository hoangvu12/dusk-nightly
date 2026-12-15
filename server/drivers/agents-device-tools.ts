import { RUN_COMMAND_TOOL } from "../../shared/device-command.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const RUN_COMMAND_DEFAULT_SECONDS = 60;
export const RUN_COMMAND_MAX_SECONDS = 600;

export const DEVICE_TOOL_NAMES: ReadonlySet<string> = new Set([RUN_COMMAND_TOOL]);

export async function callDeviceTool(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const { ok, body } = await context.client.apiResponse("/api/internal/run-command", { method: "POST", body: JSON.stringify(args) });
  if (!ok) return { text: String(body.error ?? "The command could not be run."), isError: true };
  return { text: String(body.text ?? ""), ...(body.isError === true ? { isError: true } : {}) };
}

export const DEVICE_TOOL_DEFINITIONS = [
  {
    name: RUN_COMMAND_TOOL,
    description:
      "Run a shell command on one of the person's Devices (their computers running dusk bot) and get its exit code and output. It runs from the home folder in that Device's shell: PowerShell on Windows, the login shell elsewhere. Past timeout_seconds it is stopped with everything it started.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        device: { type: "string", description: "The Device's name or id." },
        command: { type: "string" },
        timeout_seconds: { type: "integer", minimum: 1, maximum: RUN_COMMAND_MAX_SECONDS, description: `Default ${RUN_COMMAND_DEFAULT_SECONDS}.` },
      },
      required: ["device", "command"],
    },
  },
];
