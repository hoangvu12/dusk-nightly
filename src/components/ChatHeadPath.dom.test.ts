// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState, Bot, Task } from "@/state/store";

const fixture = vi.hoisted(() => ({ dispatch: vi.fn(), state: undefined as unknown as AppState, phone: false }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  fixture.state = original.initialState;
  return { ...original, useStore: () => ({ state: fixture.state, dispatch: fixture.dispatch }) };
});
vi.mock("@/lib/use-media-query", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/use-media-query")>(),
  usePhoneLayout: () => fixture.phone,
}));

const { ChatHeadPill } = await import("./ChatHeadPill");

const FIRST_MESSAGE = "create a section called Frost, i want you to ha";
const task = (threadId: string, title: string, parent?: [string, string], extra: Partial<Task> = {}): Task =>
  ({ threadId, title, createdAt: 1, updatedAt: 1, ...(parent ? { parent: { botId: parent[0], threadId: parent[1] } } : {}), ...extra });
const bot = (id: string, name: string, tasks: Task[]): Bot => ({
  id, name, threadId: tasks[0]!.threadId, mainThreadId: tasks[0]!.threadId, title: "", description: "", notifications: true, color: "purple",
  unread: false, modelSelection: { instanceId: "fake", model: "fake" }, tasks, messages: [],
} as unknown as Bot);

const gigi = bot("gigi", "Gigi", [
  task("main", FIRST_MESSAGE),
  task("cards", "UI cards: implement-spec", ["gigi", "main"], { createdAt: 2 }),
  task("grid", "Card grid", ["gigi", "cards"], { createdAt: 3 }),
  task("hover", "Card hover states", ["gigi", "cards"], { createdAt: 4, busy: true }),
]);
const momo = bot("momo", "Momo", [task("momo-main", "hello momo"), task("review", "Review the grid", ["gigi", "cards"])]);

let host: HTMLDivElement;
let root: Root;
const onToggle = vi.fn();
const click = (element: Element | null) => flushSync(() => (element as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })));
const on = (owner: Bot, threadId: string) => {
  const shown = { ...owner, threadId } as Bot;
  fixture.state = { ...fixture.state, bots: [gigi, momo].map((each) => (each.id === owner.id ? shown : each)) };
  flushSync(() => root.render(createElement(ChatHeadPill, { bot: shown, avatar: { state: "idle", motion: "none", motionKey: 0, animated: false } as never, onToggle })));
};
const path = () => [...host.querySelectorAll("[data-chathead-group] > button, [data-chathead-group] > div > button")]
  .map((button) => button.textContent || button.getAttribute("aria-label"));
const switchedTo = () => fixture.dispatch.mock.calls.map(([action]) => action).filter((action) => action.type === "switchTask").map((action) => `${action.botId}/${action.threadId}`);
const treeRows = () => [...host.querySelectorAll("[data-conversation-switcher] [role=menuitem]")].map((row) => row.querySelector("span")!.textContent);

beforeEach(async () => {
  fixture.dispatch.mockReset();
  onToggle.mockReset();
  fixture.phone = false;
  fixture.state = { ...(await import("@/state/store")).initialState, bots: [gigi, momo] };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

describe("the thread path in the header pill", () => {
  it("names the bot, the thread that started this one and this thread, and opens the one above on a click", () => {
    on(gigi, "cards");
    expect(path()).toEqual(["Gigi", "Main chat", "UI cards: implement-spec"]);
    click(host.querySelector("[data-chathead-ancestor]"));
    expect(switchedTo()).toEqual(["gigi/main"]);
  });

  it("calls a bot's main chat Main chat wherever it stands in the path, never by its first message", () => {
    on(gigi, "cards");
    expect(host.textContent).not.toContain("create a section");
    expect(host.querySelector("[data-chathead-ancestor]")!.getAttribute("title")).toBe("Main chat");
    on(gigi, "grid");
    click(host.querySelector("[data-chathead-fold]"));
    expect(host.textContent).not.toContain("create a section");
    on(gigi, "main");
    expect(path()).toEqual(["Gigi", "Main chat"]);
  });

  it("folds the threads above the nearest one into a menu, which opens the one picked", () => {
    on(gigi, "grid");
    expect(path()).toEqual(["Gigi", "Threads above", "UI cards: implement-spec", "Card grid"]);
    expect(host.querySelector("[data-chathead-levels]")).toBeNull();
    click(host.querySelector("[data-chathead-fold]"));
    const levels = [...host.querySelectorAll("[data-chathead-levels] [role=menuitem]")];
    expect(levels.map((level) => level.textContent)).toEqual(["Main chat"]);
    click(levels[0]!);
    expect(switchedTo()).toEqual(["gigi/main"]);
    expect(host.querySelector("[data-chathead-fold]")!.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens the nearest thread above from its crumb", () => {
    on(gigi, "grid");
    click(host.querySelector("[data-chathead-ancestor]"));
    expect(switchedTo()).toEqual(["gigi/cards"]);
  });

  it("says whose thread it is when a thread above belongs to another bot", () => {
    on(momo, "review");
    expect(path()).toEqual(["Momo", "Threads above", "UI cards: implement-specGigi", "Review the grid"]);
    click(host.querySelector("[data-chathead-fold]"));
    expect(host.querySelector("[data-chathead-levels] [role=menuitem]")!.textContent).toBe("Main chatGigi");
    click(host.querySelector("[data-chathead-ancestor]"));
    expect(switchedTo()).toEqual(["gigi/cards"]);
  });

  it("lists each thread under the conversation that started it in the switcher, with another bot's name, the one on screen and the one working, and opens one", () => {
    on(gigi, "grid");
    click(host.querySelector("[data-chathead-crumb]"));
    expect(treeRows()).toEqual(["Main chat", "UI cards: implement-spec", "Review the grid", "Card grid", "Card hover states", "Reset conversation…", "New conversation"]);
    expect([...host.querySelectorAll("[data-conversation-switcher] [data-conversation]")]).toHaveLength(1);
    const row = (threadId: string) => host.querySelector(`[data-conversation-switcher] [data-child-thread="${threadId}"]`)!;
    expect(row("cards").parentElement!.querySelector('[data-child-threads="cards"]')!.contains(row("grid"))).toBe(true);
    expect(row("review").textContent).toBe("Review the gridMomo");
    expect(row("grid").textContent).toBe("Card grid");
    expect(row("grid").getAttribute("aria-current")).toBe("true");
    expect(row("cards").getAttribute("aria-current")).toBeNull();
    expect(row("hover").querySelector("[aria-label]")!.getAttribute("aria-label")).toBe("Working");
    expect(row("grid").querySelector("[aria-label]")).toBeNull();
    click(row("hover"));
    expect(switchedTo()).toEqual(["gigi/hover"]);
    expect(host.querySelector("[data-chathead-crumb]")!.getAttribute("aria-expanded")).toBe("false");
  });

  it("makes the whole path one crumb on a phone, which opens the tree; the face and name still open the bot panel", () => {
    fixture.phone = true;
    on(gigi, "grid");
    expect(path()).toEqual(["Gigi", "Card grid"]);
    expect(host.querySelector("[data-chathead-fold], [data-chathead-ancestor]")).toBeNull();
    click(host.querySelector("[data-chathead-pill]"));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(host.querySelector("[data-conversation-switcher]")).toBeNull();
    click(host.querySelector("[data-chathead-crumb]"));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(treeRows()).toEqual(["Main chat", "UI cards: implement-spec", "Review the grid", "Card grid", "Card hover states", "Reset conversation…", "New conversation"]);
    click(host.querySelector('[data-child-thread="cards"]'));
    expect(switchedTo()).toEqual(["gigi/cards"]);
  });
});
