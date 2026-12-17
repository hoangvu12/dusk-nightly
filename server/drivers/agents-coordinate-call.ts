import { oversizedBrief, peerBrief } from "../peer-brief.ts";
import type { ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export interface CoordinateCall {
  canonical: Json;
  ids: string[];
  brief: string;
}

export function coordinateCall(args: Json): CoordinateCall | ToolCallResult {
  const canonical: Json = { ...args };
  delete canonical.botIds;
  delete canonical.groupId;
  delete canonical.doneWhen;
  if (canonical.bot_ids === undefined) canonical.bot_ids = args.botIds;
  if (canonical.group_id === undefined) canonical.group_id = args.groupId;
  if (canonical.done_when === undefined) canonical.done_when = args.doneWhen;
  const ids = canonical.bot_ids;
  const optional = (key: string, type: "boolean" | "string") => canonical[key] === undefined || typeof canonical[key] === type;
  const usable = Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === "string")
    && typeof canonical.message === "string" && canonical.message.trim().length > 0
    && (canonical.thread === undefined || (typeof canonical.thread === "string" && /^[\w-]{1,128}$/.test(canonical.thread)))
    && (canonical.reply === undefined || canonical.reply === "resume" || canonical.reply === "none")
    && optional("consult", "boolean") && optional("in_my_folder", "boolean")
    && (canonical.isolation === undefined || canonical.isolation === "shared" || canonical.isolation === "worktree")
    && optional("done_when", "string") && optional("expecting", "string") && optional("context", "string") && optional("reason", "string") && optional("title", "string") && optional("answers", "string")
    && (canonical.mode === undefined || canonical.mode === "async" || canonical.mode === "wait")
    && (canonical.output_schema === undefined || (typeof canonical.output_schema === "object" && canonical.output_schema !== null && !Array.isArray(canonical.output_schema)));
  if (!usable) {
    return {
      text: `coordinate_bots takes snake_case arguments: bot_ids (an array of 1-4 teammate ids) and message are required; group_id, reason, rework, title, thread ("standing", "new" or the id of a thread you opened on that teammate), reply ("resume" or "none"), consult (true or false), in_my_folder (true or false), isolation ("shared" or "worktree"), mode ("async" or "wait"), expecting, context, done_when, answers and output_schema (a JSON Schema object) are optional. Received: ${Object.keys(args).join(", ") || "none"}.`,
      isError: true,
    };
  }
  if (typeof canonical.device === "string" && canonical.device.trim() && canonical.isolation === "worktree") {
    return { text: 'Isolation "worktree" works only for teammates on this computer. Use isolation "shared".', isError: true };
  }
  const brief = canonical.answers === undefined ? peerBrief(canonical.message as string, canonical) : canonical.message as string;
  const oversized = oversizedBrief(brief);
  return oversized ? { text: oversized, isError: true } : { canonical, ids: ids as string[], brief };
}
