import type { TrackedTaskView } from "../../shared/tracked-task-view.ts";
import type { RequestAuth } from "../request-auth.ts";
import { archiveTrackedTask, botTasks, firstLine, setTrackedState, type TrackedTask, trackedTask } from "../tracked-tasks.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface TrackedTaskViewDeps {
  sees: (auth: RequestAuth) => (botId: string) => boolean;
  changed(botId: string): void;
}

const LIST = /^\/api\/bots\/([\w-]{1,128})\/tracked-tasks$/;
const ACT = /^\/api\/bots\/([\w-]{1,128})\/tracked-tasks\/([A-Z]{1,3}-\d{1,9})\/(finish|archive|unarchive)$/;

export const trackedTaskView = (botId: string, task: TrackedTask): TrackedTaskView => ({
  botId, key: task.key, title: task.title, status: task.status, firstLine: firstLine(task.body), updatedAt: task.updatedAt, originThreadId: task.originThread,
  ...(task.workerThread ? { workerThreadId: task.workerThread } : {}), links: task.links, archived: task.archivedAt !== undefined,
});

export function createTrackedTaskViewRoutes(deps: TrackedTaskViewDeps): RouteHandler {
  return async ({ res, path, method, auth, json }) => {
    const list = method === "GET" ? LIST.exec(path) : null;
    if (list) {
      if (!deps.sees(auth)(list[1]!)) return json(res, 404, { error: "no such bot" });
      return json(res, 200, { tasks: botTasks(list[1]!).map((task) => trackedTaskView(list[1]!, task)) });
    }
    const act = method === "POST" ? ACT.exec(path) : null;
    if (!act) return PASS;
    const [, botId, key, action] = act as unknown as [string, string, string, "finish" | "archive" | "unarchive"];
    const task = deps.sees(auth)(botId) ? trackedTask(botId, key) : undefined;
    if (!task) return json(res, 404, { error: "no such task" });
    if (action === "finish" && task.status !== "review") return json(res, 409, { error: "only a task waiting for review can be finished" });
    const after = action === "finish" ? setTrackedState(botId, key, "done", null, undefined, "person") : archiveTrackedTask(botId, key, action === "archive");
    deps.changed(botId);
    return json(res, 200, { task: trackedTaskView(botId, after!) });
  };
}
