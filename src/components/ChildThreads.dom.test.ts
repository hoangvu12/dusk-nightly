// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState, Bot, Group, Task } from "@/state/store";

const fixture = vi.hoisted(() => ({ dispatch: vi.fn(), state: undefined as unknown as AppState }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  fixture.state = original.initialState;
  return { ...original, useStore: () => ({ state: fixture.state, dispatch: fixture.dispatch }) };
});

const { ConversationsCard } = await import("./bot-panel/ConversationsCard");
const { BotConversations } = await import("./bot-panel/Conversations");
const { ParentThread } = await import("./ChildThreads");
const { RoomConversations } = await import("./room-panel/RoomConversations");

const task = (threadId: string, title: string, extra: Partial<Task> = {}): Task => ({ threadId, title, createdAt: 1, updatedAt: 1, ...extra });
const bot = (id: string, name: string, tasks: Task[], extra: Partial<Bot> = {}): Bot => ({
  id, name, threadId: tasks[0]!.threadId, mainThreadId: tasks[0]!.threadId, title: "", description: "", notifications: true, color: "purple",
  unread: false, modelSelection: { instanceId: "fake", model: "fake" }, tasks, messages: [], ...extra,
} as unknown as Bot);

const opener = { botId: "helper", name: "dusk bot", kind: "work" as const, at: 2, threadId: "plan" };
const helper = bot("helper", "dusk bot", [task("plan", "Plan the release")]);
const ada = bot("ada", "Ada", [task("ada-main", "Ada"), task("ada-work", "Release notes", { openedBy: opener, background: true })]);
const bo = bot("bo", "Bo", [task("bo-main", "Bo"), task("bo-work", "Changelog", { openedBy: opener, background: true, busy: true })]);
const elsewhere = bot("server-a-helper", "dusk bot", [task("server-a-main", "Hello"), task("count", "Count files", { parent: { botId: "helper", threadId: "plan" } })], { sidebarHidden: true });

let host: HTMLDivElement;
let root: Root;
const show = (node: ReturnType<typeof createElement>) => flushSync(() => root.render(node));
const click = (element: Element | null) => flushSync(() => (element as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })));
const altLeft = (target: EventTarget = window) => {
  const event = new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true });
  flushSync(() => target.dispatchEvent(event));
  return event;
};
const toPlan = [{ type: "select", id: "helper" }, { type: "switchTask", botId: "helper", threadId: "plan" }];
const switched = () => fixture.dispatch.mock.calls.map(([action]) => action).filter((action) => action.type === "switchTask" || action.type === "select");

beforeEach(async () => {
  fixture.dispatch.mockReset();
  fixture.state = { ...(await import("@/state/store")).initialState, bots: [helper, ada, bo, elsewhere] };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

describe("child threads", () => {
  it("nests every thread a conversation started under it, here and on another Device, and opens each", () => {
    show(createElement(ConversationsCard, { bot: helper }));
    const nested = host.querySelector('[data-child-threads="plan"]')!;
    expect([...nested.querySelectorAll("[data-child-thread]")].map((row) => row.textContent)).toEqual(["Release notesAda", "ChangelogBo", "Count filesdusk bot"]);
    click(nested.querySelector('[data-child-thread="count"]'));
    expect(switched()).toContainEqual({ type: "switchTask", botId: "server-a-helper", threadId: "count" });
  });

  it("nests them in the classic threads list too", () => {
    show(createElement(BotConversations, { bot: helper }));
    expect(host.querySelectorAll('[data-conversation="plan"] [data-child-thread]')).toHaveLength(3);
  });

  it("links a child back to the thread that started it, wherever the child runs", () => {
    show(createElement(ParentThread, { bot: { ...elsewhere, threadId: "count" }, drawLink: true }));
    const link = host.querySelector('[data-parent-thread="plan"]')!;
    expect(link.textContent).toBe("From #Plan the release");
    click(link);
    expect(switched()).toContainEqual({ type: "select", id: "helper" });
  });

  it("lists a room thread's children in the room panel, each linking back by the room's name", () => {
    const roomOpener = { botId: "helper", name: "dusk bot", at: 2, threadId: "room-thread" };
    const roomBot = bot("helper", "dusk bot", [task("plan", "Plan"), task("job", "QA pass", { openedBy: roomOpener, background: true })]);
    const room = { id: "room", name: "Release", threadId: "room-thread", tasks: [task("room-thread", "fake generated text")] } as unknown as Group;
    fixture.state = { ...fixture.state, bots: [roomBot, elsewhere], groups: [room] };
    show(createElement(RoomConversations, { group: room }));
    expect([...host.querySelectorAll("[data-child-thread]")].map((row) => row.getAttribute("data-child-thread"))).toEqual(["job"]);
    show(createElement(RoomConversations, { group: { ...room, threadId: "quiet-room", tasks: [task("quiet-room", "Quiet")] } as unknown as Group }));
    expect(host.innerHTML).toBe("");
    show(createElement(ParentThread, { bot: { ...roomBot, threadId: "job" }, drawLink: true }));
    expect(host.querySelector('[data-parent-thread="room-thread"]')?.textContent).toBe("From #Release");
    click(host.querySelector("[data-parent-thread]"));
    expect(switched()).toContainEqual({ type: "select", id: "room" });
  });

  it("goes up to the thread that started this one on Alt+Left, with or without the link drawn", () => {
    show(createElement(ParentThread, { bot: { ...elsewhere, threadId: "count" }, drawLink: false }));
    expect(host.innerHTML).toBe("");
    expect(altLeft().defaultPrevented).toBe(true);
    expect(switched()).toEqual(toPlan);
  });

  it("leaves Alt+Left to a field that holds text, and to a thread nothing started", () => {
    show(createElement(ParentThread, { bot: { ...elsewhere, threadId: "count" }, drawLink: false }));
    const field = document.createElement("textarea");
    host.append(field);
    field.value = "half a sentence";
    expect(altLeft(field).defaultPrevented).toBe(false);
    expect(switched()).toEqual([]);
    field.value = "";
    altLeft(field);
    expect(switched()).toEqual(toPlan);
    field.remove();
    fixture.dispatch.mockReset();
    show(createElement(ParentThread, { bot: ada, drawLink: false }));
    expect(altLeft().defaultPrevented).toBe(false);
    expect(switched()).toEqual([]);
  });

  it("leaves threads with no parent as they were", () => {
    show(createElement(ParentThread, { bot: ada, drawLink: true }));
    expect(host.innerHTML).toBe("");
    show(createElement(ConversationsCard, { bot: bot("two", "Two", [task("two-main", "Two"), task("two-side", "Side", { side: true })]) }));
    expect(host.querySelector("[data-child-threads]")).toBeNull();
    expect(host.querySelectorAll("[data-conversation]")).toHaveLength(2);
    show(createElement(ConversationsCard, { bot: bot("lone", "Lone", [task("lone-main", "Lone")]) }));
    expect(host.innerHTML).toBe("");
  });
});
