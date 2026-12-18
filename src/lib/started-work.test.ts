import { describe, expect, it } from "vitest";
import type { Bot, Task } from "@/state/store";
import { startedJobs, startedWork, teammatesWorkingLabel, waitLabel, withStartedWorkWaits } from "./started-work";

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

  it("says where each nested row sits among its siblings, so the lines joining a branch can be drawn", () => {
    const tree = bot("tree", [
      task("root", 1),
      task("a", 2, { ...under("tree", "root"), busy: true }),
      task("a1", 3, { ...under("tree", "a"), busy: true }),
      task("a1x", 4, { ...under("tree", "a1"), busy: true }),
      task("a2", 5, { ...under("tree", "a"), busy: true }),
      task("b", 6, { ...under("tree", "root"), busy: true }),
    ]);
    expect(startedWork([tree], "root").active.map((row) => `${row.threadId} ${row.lastOfParent ? "last" : "more"} [${row.openLevels.join(",")}]`))
      .toEqual(["a last []", "a1 more []", "a1x last [1]", "a2 last []", "b last []"]);
  });

  it("has nothing for a conversation that started nothing", () => {
    expect(startedWork([scout, helper], "unrelated")).toEqual({ active: [], finished: [], running: 0 });
  });
});

describe("startedJobs", () => {
  it("lists a conversation's running commands oldest first, and the ended ones apart, newest first", () => {
    const jobs = [
      { id: "j1", label: "install", startedAt: 1, state: "ended" as const },
      { id: "j2", label: "watch", startedAt: 2, state: "running" as const },
      { id: "j3", label: "build", startedAt: 3, state: "ended" as const },
      { id: "j4", label: "serve", startedAt: 4, state: "running" as const },
    ];
    const work = startedJobs([bot("scout", [task("chat", 1, { jobs }), task("other", 2)])], "chat");
    expect(work.active.map((job) => job.id)).toEqual(["j2", "j4"]);
    expect(work.finished.map((job) => job.id)).toEqual(["j3", "j1"]);
    expect(work.running).toBe(2);
    expect(startedJobs([bot("scout", [task("chat", 1, { jobs }), task("other", 2)])], "other")).toEqual({ active: [], finished: [], running: 0 });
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

  it("words the wait for its own started work plainly, and keeps the teammate wording for a hand-off the server reports", () => {
    const scout = bot("scout", [task("chat", 1), task("one", 2, { ...under("scout", "chat"), subagent: { status: "running" } }), task("two", 3, { ...under("scout", "chat"), busy: true })]);
    const own = withStartedWorkWaits({ bots: [scout] }).bots;
    expect(waitLabel(own[0]!, "task.waitingOnTeammate")).toBe("Waiting");
    expect(waitLabel(own[0]!.tasks![0]!, "task.waitingOnTeammate")).toBe("Waiting");
    expect(teammatesWorkingLabel(own, own[0]!)).toBe("Working on 2 things");
    const single = withStartedWorkWaits({ bots: [bot("scout", [task("chat", 1), task("one", 2, { ...under("scout", "chat"), busy: true })])] }).bots;
    expect(teammatesWorkingLabel(single, single[0]!)).toBe("Working on 1 thing");

    const handed = bot("scout", [task("chat", 1, { waitingForTeammates: true }), task("one", 2, { ...under("scout", "chat"), busy: true })], { waitingForTeammates: true });
    const shown = withStartedWorkWaits({ bots: [handed] }).bots;
    expect(waitLabel(shown[0]!, "task.waitingOnTeammate")).toBe("Waiting on teammate");
    expect(teammatesWorkingLabel(shown, shown[0]!)).toBe("Teammates working");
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
