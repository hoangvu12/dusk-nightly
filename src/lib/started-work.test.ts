import { describe, expect, it } from "vitest";
import type { Bot, Task } from "@/state/store";
import { startedWork, withStartedWorkWaits } from "./started-work";

const task = (threadId: string, createdAt: number, extra: Partial<Task> = {}): Task => ({ threadId, title: threadId, createdAt, ...extra });
const bot = (id: string, tasks: Task[], extra: Partial<Bot> = {}): Bot => ({ id, name: id, threadId: tasks[0]!.threadId, tasks, ...extra } as Bot);
const under = (botId: string, threadId: string) => ({ parent: { botId, threadId } });
const listed = (rows: Array<{ threadId: string; depth: number; state: string }>) => rows.map((row) => `${"  ".repeat(row.depth)}${row.threadId}: ${row.state}`);

describe("startedWork", () => {
  const scout = bot("scout", [
    task("chat", 1),
    task("old-done", 2, { ...under("scout", "chat"), subagent: { status: "done" } }),
    task("tests", 3, { ...under("scout", "chat"), subagent: { status: "running" } }),
    task("new-done", 4, { ...under("scout", "chat"), subagent: { status: "failed" } }),
    task("port", 5, { ...under("scout", "chat"), busy: true, turnStartedAt: 900 }),
    task("port-lint", 6, { ...under("scout", "port"), subagent: { status: "done" } }),
    task("asks", 7, { ...under("scout", "chat"), activity: "waiting-on-you" }),
    task("unrelated", 8, { busy: true }),
  ]);
  const helper = bot("helper", [task("helper-chat", 1), task("review", 9, { ...under("scout", "chat") }), task("review-run", 10, { ...under("helper", "review"), busy: true })]);

  it("lists what still runs with the branch that needs the person first, each thread's own work nested under it", () => {
    const work = startedWork([scout, helper], "chat");
    expect(listed(work.active)).toEqual(["asks: needs-you", "tests: working", "port: working", "  port-lint: done", "review: waiting", "  review-run: working"]);
    expect(work.running).toBe(5);
  });

  it("keeps the branches whose work has all ended apart, the newest first", () => {
    expect(listed(startedWork([scout, helper], "chat").finished)).toEqual(["new-done: failed", "old-done: done"]);
  });

  it("times a working thread from its turn's start and anything else from when it was started", () => {
    const since = Object.fromEntries(startedWork([scout, helper], "chat").active.map((row) => [row.threadId, row.since]));
    expect(since).toMatchObject({ port: 900, tests: 3 });
  });

  it("has nothing for a conversation that started nothing", () => {
    expect(startedWork([scout, helper], "unrelated")).toEqual({ active: [], finished: [], running: 0 });
  });
});

describe("withStartedWorkWaits", () => {
  const waitingOf = (bots: Bot[]) => bots.flatMap((each) => (each.tasks ?? []).filter((one) => one.waitingForTeammates).map((one) => one.threadId));

  it("marks an idle conversation as waiting while anything it started, however deep, still runs", () => {
    const scout = bot("scout", [task("chat", 1), task("job", 2, under("scout", "chat")), task("other", 3)]);
    const helper = bot("helper", [task("helper-chat", 1), task("deep", 4, { ...under("scout", "job"), subagent: { status: "running" } })]);
    const shown = withStartedWorkWaits({ bots: [scout, helper] });
    expect(waitingOf(shown.bots)).toEqual(["chat", "job"]);
    expect(shown.bots[0]!.waitingForTeammates).toBe(true);
  });

  it("leaves a conversation that is working, or asking the person, as it is", () => {
    const scout = bot("scout", [task("chat", 1, { busy: true }), task("asked", 2, { activity: "waiting-on-you" }),
      task("a", 3, { ...under("scout", "chat"), busy: true }), task("b", 4, { ...under("scout", "asked"), busy: true })], { busy: true });
    const state = { bots: [scout] };
    expect(withStartedWorkWaits(state)).toBe(state);
  });

  it("stops waiting once everything it started has ended", () => {
    const state = { bots: [bot("scout", [task("chat", 1), task("job", 2, { ...under("scout", "chat"), subagent: { status: "done" } }), task("gone", 3, { ...under("scout", "chat"), busy: true, archivedAt: 5 })])] };
    expect(withStartedWorkWaits(state)).toBe(state);
  });
});
