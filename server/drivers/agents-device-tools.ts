import { RUN_COMMAND_TOOL } from "../../shared/ask-first.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const RUN_COMMAND_DEFAULT_SECONDS = 60;
export const RUN_COMMAND_MAX_SECONDS = 600;

const LIST_DEVICES_TOOL = "list_devices";

export const DEVICE_TOOL_NAMES: ReadonlySet<string> = new Set([RUN_COMMAND_TOOL, LIST_DEVICES_TOOL]);

export const DEVICE_INSTRUCTIONS =
  `${RUN_COMMAND_TOOL} runs a shell command on any of the person's online Devices (their computers running dusk bot) as your own shell does here, and ${LIST_DEVICES_TOOL} names them. ` +
  "A Device the person names is reached this way, not over SSH.";

export async function callDeviceTool(name: string, args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  if (name === LIST_DEVICES_TOOL) {
    const { ok, body } = await context.client.apiResponse("/api/internal/devices");
    return ok ? { text: String(body.text) } : { text: String(body.error ?? "The Devices could not be listed."), isError: true };
  }
  const { ok, body } = await context.client.apiResponse("/api/internal/run-command", { method: "POST", body: JSON.stringify(args) });
  if (!ok) return { text: String(body.error ?? "The command could not be run."), isError: true };
  return { text: String(body.text ?? ""), ...(body.isError === true ? { isError: true } : {}) };
}

export const DEVICE_TOOL_DEFINITIONS = [
  {
    name: LIST_DEVICES_TOOL,
    description:
      "List the person's Devices (their computers running dusk bot): each one's name, platform, and whether it is online, unreachable (with why) or offline (with when last seen), marking the one you run on. Never answer from earlier messages or your prompt.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: RUN_COMMAND_TOOL,
    description:
      "Run a shell command on one of the person's Devices (their computers running dusk bot) and get its exit code and output. It runs from the home folder in that Device's shell: PowerShell on Windows, the login shell elsewhere. Past timeout_seconds it is stopped with everything it started. A nonzero exit or a timeout is an error result. stdout and stderr each keep about their first 30,000 characters, so send big output to a file and read the part you need. A Device the person names (\"my PC\", \"Laptop\") is that computer of theirs (list_devices), not the one you work on: run it there with device, not select_computer.",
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
