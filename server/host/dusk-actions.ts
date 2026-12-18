import type { ServerResponse } from "node:http";
import { z } from "zod";

import { DUSK_ACTION_CARD } from "../../shared/ask-first.ts";
import { describeAction, routeCall, searchActions } from "../action-catalog/call.ts";
import { findAction } from "../action-catalog/index.ts";
import type { RouteAnswer, RouteCall } from "../answer-as.ts";
import type { AskFirstOutcome, AskFirstRequest } from "../ask-first.ts";
import { DUSK_ACTION_PATH } from "../drivers/agents-manage-tool.ts";
import { PASS } from "../routes/table.ts";
import type { RequestAuth } from "../request-auth.ts";

const MAX_ANSWER = 6_000;
const HIDDEN_FIELDS: ReadonlySet<string> = new Set(["secret", "base64"]);

export type NamedKind = "bot" | "room" | "conversation" | "computer" | "device" | "engine account";
const NAMED_BY_SEGMENT: Readonly<Record<string, NamedKind>> = {
  bots: "bot", "bot-moves": "bot", "device-moves": "bot", groups: "room", threads: "conversation", tasks: "conversation",
  computers: "computer", devices: "device", instances: "engine account",
};

const bodySchema = z.union([
  z.strictObject({ search: z.string().min(1).max(200) }),
  z.strictObject({ action: z.string().min(1).max(80), input: z.record(z.string(), z.unknown()).default({}), device: z.string().min(1).max(128).optional() }),
]);

export interface DuskActionsDeps {
  refusal(botId: string, threadId: string, writesInstructions: boolean, actsAsPerson: boolean): string | null;
  workspaceMoving(): boolean;
  actingAs(threadId: string, generation: string): { auth: RequestAuth; person: boolean } | { refused: string };
  device(nameOrId: string): { id: string; name: string } | undefined;
  nameOf(kind: NamedKind, id: string): string | undefined;
  answer(auth: RequestAuth, call: RouteCall): Promise<RouteAnswer>;
  decided(row: { threadId: string; botId: string; botName: string; tool: string; summary: string; asked?: Exclude<AskFirstOutcome, "deny"> }): void;
}

export interface DuskActionsContext {
  method: string;
  path: string;
  res: ServerResponse;
  json: (res: ServerResponse, status: number, body: unknown) => void;
  bot: { id: string; name: string };
  threadId: string;
  generation: string;
  readBody: () => Promise<unknown>;
  ask: (request: AskFirstRequest) => Promise<AskFirstOutcome>;
}

const NOT_ALLOWED = "The person did not allow this, so nothing changed. Do not ask again in chat unless they bring it up.";
const shown = (name: string, value: unknown) => `${name}: ${HIDDEN_FIELDS.has(name) ? "(hidden)" : JSON.stringify(value).slice(0, 300)}`;
const kindsByParam = (path: string) => new Map([...path.matchAll(/\/([\w-]+)\/:(\w+)/g)].flatMap(([, segment, param]) => NAMED_BY_SEGMENT[segment!] ? [[param!, NAMED_BY_SEGMENT[segment!]!] as const] : []));
const answerText = (answer: RouteAnswer) => (typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body)).slice(0, MAX_ANSWER);
const errorOf = (answer: RouteAnswer) => {
  const error = (answer.body as { error?: unknown } | null)?.error;
  return typeof error === "string" && error.trim() ? error.slice(0, 300) : `It answered ${answer.status}.`;
};

export function createDuskActions(deps: DuskActionsDeps) {
  return {
    async internal(ctx: DuskActionsContext): Promise<typeof PASS | void> {
      if (ctx.path !== DUSK_ACTION_PATH) return PASS;
      if (ctx.method !== "POST") return ctx.json(ctx.res, 405, { error: "method not allowed" });
      const parsed = bodySchema.safeParse(await ctx.readBody());
      if (!parsed.success) return ctx.json(ctx.res, 400, { error: "dusk_action takes search (words), or action (an id from search) with input and optionally device." });
      const body = parsed.data;
      if ("search" in body) {
        const found = searchActions(body.search);
        return ctx.json(ctx.res, 200, { text: found.length ? found.map(describeAction).join("\n") : `No Action matches "${body.search}". Try other words.` });
      }
      const action = findAction(body.action);
      if (!action) return ctx.json(ctx.res, 404, { error: `No Action "${body.action}": search for its id first.` });
      if (action.personOnly) return ctx.json(ctx.res, 403, { error: `${action.title} is the person's to do, never a bot's. Tell them it is in ${action.personOnly.doneIn}.` });
      const input = action.input.safeParse(body.input);
      if (!input.success) return ctx.json(ctx.res, 400, { error: `${action.id} input: ${z.prettifyError(input.error).slice(0, 600)}` });
      const device = body.device === undefined ? undefined : deps.device(body.device);
      if (body.device !== undefined && !device) return ctx.json(ctx.res, 404, { error: `No device "${body.device}": list them with the device.list Action.` });
      const acting = deps.actingAs(ctx.threadId, ctx.generation);
      if ("refused" in acting) return ctx.json(ctx.res, 403, { error: acting.refused });
      const refused = deps.refusal(ctx.bot.id, ctx.threadId, action.id === "bot.set-soul", acting.person);
      if (refused) return ctx.json(ctx.res, 403, { error: refused });
      const writes = action.method !== "GET";
      if (writes && deps.workspaceMoving()) return ctx.json(ctx.res, 409, { error: "dusk bot is moving or restoring this workspace; try again when it is done." });
      const kinds = kindsByParam(action.path);
      const line = (name: string, value: unknown) => {
        const kind = kinds.get(name);
        const named = kind && typeof value === "string" ? deps.nameOf(kind, value) : undefined;
        return named ? `${kind}: ${named}` : shown(name, value);
      };
      const change = [...Object.entries(input.data).map(([name, value]) => line(name, value)), ...(device ? [`on: ${device.name}`] : [])].join("\n");
      const asked = action.asksFirst(input.data) ? await ctx.ask({ tool: DUSK_ACTION_CARD, subject: action.title, change }) : undefined;
      if (asked === "deny") return ctx.json(ctx.res, 403, { error: NOT_ALLOWED });
      const answer = await deps.answer(acting.auth, routeCall(action, input.data, device?.id));
      if (answer.status < 200 || answer.status >= 300) return ctx.json(ctx.res, answer.status, { error: `${action.title}: ${errorOf(answer)}` });
      if (writes) deps.decided({ threadId: ctx.threadId, botId: ctx.bot.id, botName: ctx.bot.name, tool: "dusk_action", summary: `${action.title}: ${change.replace(/\n/g, "; ")}`, asked });
      return ctx.json(ctx.res, 200, { text: `${action.title}: done.${action.done ? ` ${action.done}` : ""}\n${answerText(answer)}` });
    },
  };
}
