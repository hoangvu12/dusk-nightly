// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, AppState, Bot, Task } from "@/state/store";

const { BotEditorStore, initialState } = await import("@/state/store");
const { StartedWorkCard, StartedWorkPill } = await import("./StartedWork");

const task = (threadId: string, createdAt: number, extra: Partial<Task> = {}): Task => ({ threadId, title: threadId, createdAt, ...extra });
const bot = (id: string, name: string, tasks: Task[]): Bot => ({
  id, name, threadId: tasks[0]!.threadId, title: "", description: "", notifications: true, color: "purple", unread: false,
  modelSelection: { instanceId: "fake", model: "fake" }, tasks, messages: [],
} as unknown as Bot);
const under = (botId: string, threadId: string) => ({ parent: { botId, threadId } });

const fleet = (ended: readonly string[] = []): Bot[] => {
  const subagent = (threadId: string, createdAt: number, parent = "chat") =>
    task(threadId, createdAt, { ...under("scout", parent), subagent: { status: ended.includes(threadId) ? "done" : "running" } });
  return [
    bot("scout", "Scout", [
      task("chat", 1),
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
    createElement(StartedWorkCard, { key: "card", threadId: "chat", botId: "scout" }),
  ] })));
}
const click = (element: Element | null | undefined) => flushSync(() => (element as HTMLElement).click());
const pill = () => host.querySelector<HTMLElement>("[data-started-pill]");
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
    click(pill());
    expect(rows()).toEqual(["tests: working", "port: working", "  port checks: working", "review: working"]);
    await vi.waitFor(() => expect(pill()).toBeNull());
  });

  it("keeps what has ended behind a count that opens", () => {
    show(fleet());
    click(pill());
    expect(finished()!.textContent).toBe("2 finished");
    expect(finished()!.getAttribute("aria-expanded")).toBe("false");
    click(finished());
    expect(finished()!.getAttribute("aria-expanded")).toBe("true");
    expect(rows().slice(4)).toEqual(["lint: failed", "old notes: done"]);
  });

  it("opens a row's thread, and stops a thread but offers no stop for an engine's subagent", () => {
    show(fleet());
    click(pill());
    click(host.querySelector('[data-started-row="review"] button'));
    expect(sent).toContainEqual({ type: "switchTask", botId: "helper", threadId: "review" });
    click(named("Stop port"));
    expect(sent).toContainEqual({ type: "interrupt", botId: "scout", threadId: "port" });
    expect(named("Stop tests")).toBeUndefined();
  });

  it("moves a branch behind the count as it ends, and goes once nothing runs", async () => {
    show(fleet());
    click(pill());
    show(fleet(["tests"]));
    await vi.waitFor(() => expect(rows()).toEqual(["port: working", "  port checks: working", "review: working"]));
    expect(finished()!.textContent).toBe("3 finished");
    show(fleet(["tests", "port", "port checks", "review"]));
    await vi.waitFor(() => expect(card()).toBeNull());
    expect(pill()).toBeNull();
  });

  it("folds back to the pill from its header", async () => {
    show(fleet());
    click(pill());
    click(card()!.querySelector('button[aria-expanded="true"]'));
    await vi.waitFor(() => expect(pill()!.textContent).toBe("Subagents4"));
  });
});
