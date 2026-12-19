import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { createTrackedTaskLifecycle } from "./host/tracked-task-lifecycle.ts";
import { createTrackedTasks, type LedgerContext, listTrackedTasks, parseListFilter, trackedTask, updateTrackedTasks } from "./tracked-tasks.ts";

function ledger(overrides: Partial<LedgerContext> = {}): LedgerContext {
  return { botId: `bot-${randomUUID()}`, prefixFrom: "Nova", editor: "thread:chat", threadId: "chat", latestRequest: "m-ask", mayOwn: (id) => id === "quill", ...overrides };
}

function created(context: LedgerContext, tasks: unknown[]) {
  const result = createTrackedTasks(context, tasks);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.tasks;
}

describe("tracked tasks", () => {
  it("creates a batch in order with the bot's prefix and the latest request as its address", () => {
    const context = ledger();
    const [venues, csv] = created(context, [{ title: "Venue shortlist", body: "Three venues near the office\nprivate: budget 4k" }, { title: "Expense CSV", owner: "quill" }]);
    expect([venues!.key, csv!.key]).toEqual(["NOV-1", "NOV-2"]);
    expect(venues).toMatchObject({ version: 1, status: "started", owner: context.botId, messages: [{ threadId: "chat", messageId: "m-ask" }] });
    expect(csv!.owner).toBe("quill");
  });

  it("creates nothing when any entry is invalid, naming every problem", () => {
    const context = ledger();
    const result = createTrackedTasks(context, [{ title: "Fine" }, { body: "no title" }, { title: "Bad link", links: [{ pr_url: "ftp://x" }] }, { title: "Stranger", owner: "nobody" }]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toEqual([expect.stringContaining("tasks[1].title"), expect.stringContaining("tasks[2].links[0]"), expect.stringContaining("tasks[3].owner")]);
    expect(listTrackedTasks(context.botId, {}).open).toEqual([]);
  });

  it("refuses a change to a field someone else changed since the version read, and keeps the whole call unsaved", () => {
    const context = ledger();
    const [first, second] = created(context, [{ title: "Report", body: "draft" }, { title: "Slides" }]);
    expect(updateTrackedTasks({ ...context, editor: "thread:other" }, [{ key: first!.key, version: 1, body: "their notes" }]).ok).toBe(true);
    const clash = updateTrackedTasks(context, [{ key: second!.key, version: 1, status: "done" }, { key: first!.key, version: 1, body: "my notes" }]);
    expect(clash).toMatchObject({ ok: false, conflicts: [{ key: first!.key, version: 2, body: "their notes" }] });
    expect(trackedTask(context.botId, second!.key)!.status).toBe("started");
    expect(updateTrackedTasks(context, [{ key: first!.key, version: 1, title: "Quarterly report" }])).toMatchObject({ ok: true, tasks: [{ title: "Quarterly report", body: "their notes", version: 3 }] });
  });

  it("applies body edits in order only when each old string occurs exactly once", () => {
    const context = ledger();
    const [task] = created(context, [{ title: "Trip", body: "Next: book hotel\nNext: book train" }]);
    expect(updateTrackedTasks(context, [{ key: task!.key, version: 1, body_edits: [{ old_string: "Next", new_string: "Done" }] }])).toMatchObject({ ok: false, errors: [expect.stringContaining("occurs 2 times")] });
    const edited = updateTrackedTasks(context, [{ key: task!.key, version: 1, body_edits: [{ old_string: "book hotel", new_string: "hotel booked" }, { old_string: "Next: hotel", new_string: "Done: hotel" }] }]);
    expect(edited).toMatchObject({ ok: true, tasks: [{ body: "Done: hotel booked\nNext: book train" }] });
  });

  it("lists open tasks with their first line, then closed ones, and reads whole bodies only by key", () => {
    const context = ledger();
    const [open, closed] = created(context, [{ title: "Open one", body: "\nFirst line\nsecret rest" }, { title: "Closed one" }]);
    updateTrackedTasks(context, [{ key: closed!.key, version: 1, status: "done" }]);
    const listed = listTrackedTasks(context.botId, {});
    expect(listed.open.map((task) => task.key)).toEqual([open!.key]);
    expect(listed.closed.map((task) => task.key)).toEqual([closed!.key]);
    expect(parseListFilter({ include_body: true }, context)).toEqual({ error: expect.stringContaining("include_body needs keys") });
    expect(parseListFilter({ status_categories: ["completed"] }, context)).toEqual({ categories: ["completed"] });
  });
});

describe("tracked task lifecycle", () => {
  const lifecycle = (live: Set<string>, owed = false) => createTrackedTaskLifecycle({ workerLive: (_bot, thread) => live.has(thread), resultOwed: () => owed, changed: () => {} });

  it("puts a new task with no worker back in the queue when the turn ends", () => {
    const context = ledger();
    const [task] = created(context, [{ title: "Wait for their date" }]);
    lifecycle(new Set()).turnEnded(context.botId, "chat");
    expect(trackedTask(context.botId, task!.key)!.status).toBe("queued");
  });

  it("keeps a task in progress while its thread works, waits for review after the turn that got its result, and reopens on a follow-up", () => {
    const context = ledger();
    const [task] = created(context, [{ title: "Research venues" }]);
    const live = new Set(["worker-1"]);
    const hooks = lifecycle(live);
    hooks.launched(context.botId, task!.key, "worker-1");
    hooks.turnEnded(context.botId, "chat");
    expect(trackedTask(context.botId, task!.key)).toMatchObject({ status: "started", workerThread: "worker-1" });
    live.delete("worker-1");
    hooks.returned("worker-1");
    hooks.turnEnded(context.botId, "chat");
    expect(trackedTask(context.botId, task!.key)!.status).toBe("review");
    hooks.messaged("worker-1");
    expect(trackedTask(context.botId, task!.key)!.status).toBe("started");
  });

  it("leaves the status the bot set itself, and cancels a stopped task", () => {
    const context = ledger();
    const [task] = created(context, [{ title: "Expense CSV" }]);
    const hooks = lifecycle(new Set());
    hooks.launched(context.botId, task!.key, "worker-2");
    hooks.returned("worker-2");
    updateTrackedTasks(context, [{ key: task!.key, version: trackedTask(context.botId, task!.key)!.version, status: "done" }]);
    hooks.turnEnded(context.botId, "chat");
    expect(trackedTask(context.botId, task!.key)!.status).toBe("done");
    const [other] = created(context, [{ title: "Long build" }]);
    hooks.launched(context.botId, other!.key, "worker-3");
    hooks.stopped("worker-3");
    expect(trackedTask(context.botId, other!.key)!.status).toBe("canceled");
  });

  it("holds review until the parent has taken the result in", () => {
    const context = ledger();
    const [task] = created(context, [{ title: "Slow check" }]);
    const hooks = lifecycle(new Set(), true);
    hooks.launched(context.botId, task!.key, "worker-4");
    hooks.returned("worker-4");
    hooks.turnEnded(context.botId, "chat");
    expect(trackedTask(context.botId, task!.key)!.status).toBe("started");
  });
});
