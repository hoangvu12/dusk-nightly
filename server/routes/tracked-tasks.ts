import { createTrackedTasks, firstLine, type LedgerContext, listTrackedTasks, parseListFilter, STATUS_LABEL, type TrackedTask, updateTrackedTasks } from "../tracked-tasks.ts";
import type { BotRecord } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const TRACKED_TASKS_PATH = "/api/internal/tracked-tasks";
export const TASKS_STAY_WITH_OPENER = "Tasks belong to the bot the person talks to: put what this task needs in your result, and the bot that opened this thread records it.";

export interface TrackedTaskRouteDeps {
  from: BotRecord;
  fromThreadId: string;
  ownsThread(botId: string, threadId: string): boolean;
  refusal(threadId: string): string | null;
  context: LedgerContext;
  members(): Array<{ id: string; name: string }>;
  readBody(): Promise<unknown>;
  changed(botId: string): void;
}

const ownerName = (task: TrackedTask, self: BotRecord, members: ReadonlyArray<{ id: string; name: string }>) =>
  task.owner === self.id ? "me" : task.owner === "" ? "unowned" : members.find((member) => member.id === task.owner)?.name ?? task.owner;

const head = (task: TrackedTask) => `${task.key} v${task.version} [${STATUS_LABEL[task.status]}] ${task.title}`;

export function createTrackedTaskRoute(deps: TrackedTaskRouteDeps): RouteHandler {
  return async ({ res, path, method, json }) => {
    if (method !== "POST" || path !== TRACKED_TASKS_PATH) return PASS;
    if (!deps.ownsThread(deps.from.id, deps.fromThreadId)) return json(res, 403, { error: "source conversation does not belong to sender" });
    const refused = deps.refusal(deps.fromThreadId);
    if (refused) return json(res, 403, { error: refused });
    const body = await deps.readBody();
    const args = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
    const members = deps.members().filter((member) => member.id !== deps.from.id);
    const { context } = deps;
    if (args.action === "list") {
      const filter = parseListFilter(args, context);
      if ("error" in filter) return json(res, 400, { error: filter.error });
      const { open, closed, cursor } = listTrackedTasks(deps.from.id, filter);
      const lines = [
        open.length ? `Open:\n${open.map((task) => `- ${head(task)} (owner: ${ownerName(task, deps.from, members)})${filter.includeBody ? `\n${task.body || "(no body)"}` : firstLine(task.body) ? `: ${firstLine(task.body)}` : ""}`).join("\n")}` : filter.cursor ? "" : "Open: none",
        closed.length ? `Closed, newest first:\n${closed.map((task) => `- ${head(task)}${filter.includeBody ? `\n${task.body || "(no body)"}` : ""}`).join("\n")}` : "",
        cursor !== undefined ? `More closed tasks: list again with cursor ${cursor}.` : "",
        `Members: ${[`${deps.from.name} [id: ${deps.from.id}] (you)`, ...members.map((member) => `${member.name} [id: ${member.id}]`)].join(", ")}`,
      ];
      return json(res, 200, { text: lines.filter(Boolean).join("\n\n") });
    }
    const result = args.action === "create" ? createTrackedTasks(context, args.tasks) : args.action === "update" ? updateTrackedTasks(context, args.updates) : undefined;
    if (!result) return json(res, 400, { error: "action must be create, update or list" });
    if (!result.ok) {
      const current = result.conflicts?.map((task) => `- ${head(task)}, last changed by ${task.editor === "dusk" ? "dusk" : task.editor.startsWith("thread:") ? "a chat of yours" : task.editor}\n${task.body}`).join("\n") ?? "";
      return json(res, 409, { error: `Nothing was saved:\n${result.errors.map((error) => `- ${error}`).join("\n")}${current ? `\n\nCurrent records:\n${current}` : ""}` });
    }
    deps.changed(deps.from.id);
    return json(res, 200, { text: `${args.action === "create" ? "Created" : "Saved"}:\n${result.tasks.map((task) => `- ${head(task)}${task.workerThread ? ` [thread id: ${task.workerThread}]` : ""}`).join("\n")}` });
  };
}
