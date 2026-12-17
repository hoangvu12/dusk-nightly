import type { ControlResult } from "../host/assignment-control.ts";
import type { BotRecord } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

/** Only dispatch inside the internal capability gate. */
export function createAssignmentControlRoute(deps: {
  from: BotRecord;
  fromThreadId: string;
  ownsThread(botId: string, threadId: string): boolean;
  readBody(): Promise<unknown>;
  handle(asker: { sender: BotRecord; threadId: string }, body: unknown): Promise<ControlResult>;
}): RouteHandler {
  return async ({ res, path, method, json }) => {
    if (method !== "POST" || path !== "/api/internal/assignment-control") return PASS;
    if (!deps.ownsThread(deps.from.id, deps.fromThreadId)) return json(res, 403, { error: "source conversation does not belong to sender" });
    const result = await deps.handle({ sender: deps.from, threadId: deps.fromThreadId }, await deps.readBody());
    return json(res, result.status, result.error !== undefined ? { error: result.error } : { text: result.text });
  };
}
