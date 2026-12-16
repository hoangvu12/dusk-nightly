import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";

import type { WireComputer } from "../../shared/computers.ts";
import { writeFileAtomicIfChanged } from "../atomic.ts";
import type { json as sendJson } from "../harness/http.ts";
import { PASS } from "../routes/table.ts";

const CHOICE = "/api/internal/computer/choice";

export interface ComputerChoiceContext {
  method: string;
  path: string;
  res: ServerResponse;
  json: typeof sendJson;
  botId: string;
  threadId: string;
  readBody: () => Promise<unknown>;
  restartsOnOwnComputer(): boolean;
}

export function createComputerChoice(deps: { dataDir: string; computers(): WireComputer[] }) {
  const file = join(deps.dataDir, "thread-computers.json");
  const key = (botId: string, threadId: string) => `${botId} ${threadId}`;
  const load = (): Record<string, string> => {
    try { return JSON.parse(readFileSync(file, "utf8")) as Record<string, string>; }
    catch { return {}; }
  };
  const chosen = (botId: string, threadId: string) => {
    const id = load()[key(botId, threadId)];
    return id === undefined ? undefined : deps.computers().find((computer) => computer.id === id);
  };

  return {
    alias: (botId: string, threadId: string): string | null => chosen(botId, threadId)?.alias ?? null,
    chosenByThreadsOf: (botId: string): Set<string> => new Set(Object.entries(load()).filter(([pinned]) => pinned.startsWith(`${botId} `)).map(([, id]) => id)),
    async route(ctx: ComputerChoiceContext): Promise<typeof PASS | void> {
      if (ctx.path !== CHOICE) return PASS;
      const computers = deps.computers();
      const names = computers.map((computer) => computer.name);
      if (ctx.method === "GET") {
        return void ctx.json(ctx.res, 200, { computers: computers.map(({ name, kind }) => ({ name, kind })), chosen: chosen(ctx.botId, ctx.threadId)?.name ?? null });
      }
      if (ctx.method !== "POST") return void ctx.json(ctx.res, 405, { error: "method not allowed" });
      const body = await ctx.readBody().catch(() => null) as { name?: unknown } | null;
      const name = typeof body?.name === "string" ? body.name.trim().toLowerCase() : "";
      const computer = computers.find((one) => one.name.toLowerCase() === name);
      if (!computer) {
        return void ctx.json(ctx.res, 404, { error: names.length ? `No computer has that name. The owner's computers: ${names.join(", ")}.` : "The owner has added no computers." });
      }
      writeFileAtomicIfChanged(file, `${JSON.stringify({ ...load(), [key(ctx.botId, ctx.threadId)]: computer.id }, null, 2)}\n`);
      if (ctx.restartsOnOwnComputer()) {
        return void ctx.json(ctx.res, 200, { status: "pending", computer: computer.name,
          message: `End this turn now without using the previous computer tools. dusk bot will continue the original request on ${computer.name} with a fresh tool connection.` });
      }
      return void ctx.json(ctx.res, 200, { status: "chosen", computer: computer.name, message: `${computer.name} is chosen for this conversation. Its next screen action uses it.` });
    },
  };
}
