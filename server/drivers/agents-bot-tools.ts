import { peerName } from "../peer-roster.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

const ROWS_SHOWN = 60;

export const BOT_TOOL_NAMES: ReadonlySet<string> = new Set(["list_bots", "get_bot"]);

export const BOT_TOOL_DEFINITIONS = [
  {
    name: "list_bots",
    description:
      "Every other bot you can contact: id, Device, what it is doing since when, model. A working bot still takes new work. Never answer from earlier messages or your prompt.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_bot",
    description:
      "A bot's settings (model, skills, MCP servers, memory, approval), what it is doing since when, its open threads and automations, and its Device's engines, read live there. Never answer from earlier messages or your prompt.",
    inputSchema: { type: "object", additionalProperties: false, properties: { bot: { type: "string", description: "Id or name; omit for yourself." } } },
  },
];

function row(bot: Json): string {
  const title = typeof bot.title === "string" && bot.title ? ` (${peerName(bot.title)})` : "";
  const model = typeof bot.model === "string" && bot.model ? ` · model ${bot.model}` : "";
  return `- ${peerName(String(bot.name))}${title} [id: ${String(bot.id)}] · ${String(bot.device)} · ${String(bot.state ?? "")}${model}${bot.chiefOfStaff === true ? " · Chief of Staff" : ""}${bot.othersTeam === true ? " · reports to someone else" : ""}${bot.runsCommands === false ? " · no computer: can't run code" : ""}`;
}

export async function callBotTool(name: string, args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  if (name === "get_bot") {
    const bot = typeof args.bot === "string" && args.bot.trim() ? `?bot=${encodeURIComponent(args.bot.trim())}` : "";
    const { ok, body } = await context.client.apiResponse(`/api/internal/bot${bot}`);
    return ok ? { text: String(body.text) } : { text: String(body.error ?? "That bot could not be read."), isError: true };
  }
  const r = await context.client.api(`/api/internal/agents?self=${encodeURIComponent(context.botId)}`);
  const bots = Array.isArray(r.bots) ? r.bots as Json[] : [];
  const incomplete = typeof r.incomplete === "string" ? [`incomplete: ${r.incomplete}`] : [];
  if (!bots.length) return { text: ["No other bots you can reach.", ...incomplete].join("\n") };
  const more = bots.length > ROWS_SHOWN ? [`- …and ${bots.length - ROWS_SHOWN} more`] : [];
  return { text: [`Bots you can reach (${bots.length}):`, ...bots.slice(0, ROWS_SHOWN).map(row), ...more, ...incomplete].join("\n") };
}
