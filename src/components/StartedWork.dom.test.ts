// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, AppState, Bot, Task } from "@/state/store";

const { BotEditorStore, initialState } = await import("@/state/store");
const { StartedWorkCard, StartedWorkPill, useStartedWorkJoined } = await import("./StartedWork");

const task = (threadId: string, createdAt: number, extra: Partial<Task> = {}): Task => ({ threadId, title: threadId, createdAt, ...extra });
const bot = (id: string, name: string, tasks: Task[]): Bot => ({
  id, name, threadId: tasks[0]!.threadId, title: "", description: "", notifications: true, color: "purple", unread: false,
  modelSelection: { instanceId: "fake", model: "fake" }, tasks, messages: [],
} as unknown as Bot);
const under = (botId: string, threadId: string) => ({ parent: { botId, threadId } });

const JOBS: NonNullable<Task["jobs"]> = [
  { id: "j1", label: "install", startedAt: 1, state: "ended" },
  { id: "j2", label: "test watch", startedAt: 2, state: "running" },
  { id: "j3", label: "dev server", startedAt: 3, state: "running" },
];

const fleet = (ended: readonly string[] = [], jobs?: Task["jobs"]): Bot[] => {
  const subagent = (threadId: string, createdAt: number, parent = "chat") =>
    task(threadId, createdAt, { ...under("scout", parent), subagent: { status: ended.includes(threadId) ? "done" : "running" } });
  return [
    bot("scout", "Scout", [
      task("chat", 1, { jobs }),
      task("old notes", 2, { ...under("scout", "chat"), subagent: { status: "done" } }),
      subagent("tests", 3),
      task("lint", 4, { ...under("scout", "chat"), subagent: { status: "failed" } }),
      task("port", 5, { ...under("scout", "chat"), busy: !ended.includes("port") }),
      subagent("port checks", 6, "port"),
    ]),
    bot("helper", "Helper", [task("helper-chat", 1), task("review", 7, { ...under("scout", "chat"), busy: !ended.includes("review") })]),
  ];
};

let host: HTMLDivElement;
let root: Root;
let state: AppState;
const sent: Action[] = [];

function show(bots: Bot[]) {
  state = { ...initialState, bots };
  const value = { state, dispatch: (action: Action) => { sent.push(action); }, flushBotPatches: async () => null, refreshInstances: async () => {}, refreshModels: async () => {} };
  flushSync(() => root.render(createElement(BotEditorStore, { value, children: [
    createElement(StartedWorkPill, { key: "pill", threadId: "chat", jumpShown: false, jump: null }),
    createElement(StartedWorkCard, { key: "card", threadId: "chat", botId: "scout", joined: true }),
    createElement(Frame, { key: "frame" }),
  ] })));
}
const Frame = () => createElement("i", { "data-joined": String(useStartedWorkJoined("chat")) });
const joined = () => host.querySelector<HTMLElement>("[data-joined]")!.dataset.joined;
const click = (element: Element | null | undefined) => flushSync(() => (element as HTMLElement).click());
const pill = () => host.querySelector<HTMLElement>("[data-started-pill]");
const openPill = (tab = "agents") => click(pill()!.querySelector(`[data-started-tab="${tab}"]`)!.closest("button"));
const tabs = () => [...host.querySelectorAll<HTMLElement>('[data-started-work] [role="tab"]')].map((tab) => `${tab.textContent}${tab.getAttribute("aria-selected") === "true" ? " (chosen)" : ""}`);
const jobs = () => [...host.querySelectorAll<HTMLElement>("[data-started-job]")].map((row) => `${row.querySelector("span[title]")!.textContent}: ${row.dataset.state}`);
const card = () => host.querySelector<HTMLElement>("[data-started-work]");
const rows = () => [...host.querySelectorAll<HTMLElement>("[data-started-row]")].map((row) => `${"  ".repeat(Number(row.dataset.depth))}${row.dataset.startedRow}: ${row.dataset.state}`);
const finished = () => host.querySelector<HTMLElement>("[data-started-finished]");
const named = (label: string) => [...host.querySelectorAll<HTMLElement>("button")].find((button) => button.getAttribute("aria-label") === label);

beforeEach(() => {
  sent.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  show(fleet(["tests", "port", "port checks", "review"]));
  await vi.waitFor(() => expect(card()).toBeNull());
  flushSync(() => root.unmount());
  host.remove();
});

describe("what a chat started that still runs", () => {
  it("shows nothing for a chat whose started work has all ended", () => {
    show(fleet(["tests", "port", "port checks", "review"]));
    expect(pill()).toBeNull();
    expect(card()).toBeNull();
  });

  it("stays folded to a pill that counts what runs, and opens to the rows with each thread's own work under it", async () => {
    show(fleet());
    expect(card()).toBeNull();
    expect(pill()!.textContent).toBe("Subagents4");
    expect(joined()).toBe("false");
    openPill();
    expect(rows()).toEqual(["tests: working", "port: working", "  port checks: working", "review: working"]);
    expect(joined()).toBe("true");
    await vi.waitFor(() => expect(pill()).toBeNull());
  });

  it("keeps what has ended behind a count that opens", () => {
    show(fleet());
    openPill();
    expect(finished()!.textContent).toBe("2 finished");
    expect(finished()!.getAttribute("aria-expanded")).toBe("false");
    click(finished());
    expect(finished()!.getAttribute("aria-expanded")).toBe("true");
    expect(rows().slice(4)).toEqual(["lint: failed", "old notes: done"]);
  });

  it("opens a row's thread, and stops a thread but offers no stop for an engine's subagent", () => {
    show(fleet());
    openPill();
    click(host.querySelector('[data-started-row="review"] button'));
    expect(sent).toContainEqual({ type: "switchTask", botId: "helper", threadId: "review" });
    click(named("Stop port"));
    expect(sent).toContainEqual({ type: "interrupt", botId: "scout", threadId: "port" });
    expect(named("Stop tests")).toBeUndefined();
  });

  it("moves a branch behind the count as it ends, and goes once nothing runs", async () => {
    show(fleet());
    openPill();
    show(fleet(["tests"]));
    await vi.waitFor(() => expect(rows()).toEqual(["port: working", "  port checks: working", "review: working"]));
    expect(finished()!.textContent).toBe("3 finished");
    show(fleet(["tests", "port", "port checks", "review"]));
    await vi.waitFor(() => expect(card()).toBeNull());
    expect(pill()).toBeNull();
  });

  it("folds back to the pill from its header", async () => {
    show(fleet());
    openPill();
    click(card()!.querySelector("[data-started-fold]"));
    await vi.waitFor(() => expect(pill()!.textContent).toBe("Subagents4"));
    await vi.waitFor(() => expect(joined()).toBe("false"));
  });

  it("counts the background commands beside the subagents and opens on the one picked, each under its own tab", () => {
    show(fleet([], JOBS));
    expect([...pill()!.querySelectorAll("[data-started-tab]")].map((tab) => `${(tab as HTMLElement).dataset.startedTab} ${tab.textContent}`)).toEqual(["agents 4", "jobs 2"]);
    openPill("jobs");
    expect(tabs()).toEqual(["Subagents4", "Running2 (chosen)"]);
    expect(jobs()).toEqual(["test watch: running", "dev server: running"]);
    expect(rows()).toEqual([]);
    expect(finished()!.textContent).toBe("1 finished");
    click(finished());
    expect(jobs()[2]).toBe("install: ended");
    expect(card()!.querySelectorAll('[aria-label^="Stop"]')).toHaveLength(0);
    click(host.querySelector('[data-started-work] [role="tab"]'));
    expect(tabs()).toEqual(["Subagents4 (chosen)", "Running2"]);
    expect(rows()).toHaveLength(4);
    expect(jobs()).toEqual([]);
  });

  it("shows the commands alone when only they run, and goes when the last one ends", async () => {
    const all = ["tests", "port", "port checks", "review"];
    show(fleet(all, JOBS));
    expect(pill()!.textContent).toBe("Running2");
    openPill("jobs");
    expect(tabs()).toEqual([]);
    expect(jobs()).toHaveLength(2);
    show(fleet(all, JOBS.map((job) => ({ ...job, state: "ended" as const }))));
    await vi.waitFor(() => expect(card()).toBeNull());
    await vi.waitFor(() => expect(pill()).toBeNull());
  });
});
