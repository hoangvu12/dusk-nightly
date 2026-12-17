// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, AppState, Bot, Group, InstanceInfo, Message, Task } from "@/state/store";
import { failedTurnTool } from "../../shared/failed-turn";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/cloud-guest", () => ({ useCanWriteIn: () => true }));

const { Sidebar } = await import("./Sidebar");
const { BotOrderRow, NeedsYouTopRow } = await import("./AppSettingsRows");
const { BotEditorStore, initialState, reducer } = await import("@/state/store");
const { setLocale } = await import("@/lib/i18n");
const { PINNED_SECTION_ID, userSectionId } = await import("@/lib/sidebar-layout");
const { PHONE_LAYOUT } = await import("@/lib/use-media-query");

const MINUTE = 60_000;
const NOW = new Date(2026, 11, 17, 21, 40).getTime();

const task = (threadId: string, minutesAgo: number, extra: Partial<Task> = {}): Task =>
  ({ threadId, title: "Chat", createdAt: 1, updatedAt: NOW - minutesAgo * MINUTE, busy: false, activity: "idle", modelSelection: { instanceId: "test", model: "m" }, approvalMode: "ask", ...extra });
const said = (id: string, text: string): Message => ({ id, role: "bot", kind: "text", text, at: NOW - 60 * MINUTE });
const bot = (id: string, section: string | undefined, minutesAgo: number, extra: Partial<Bot> = {}, taskExtra: Partial<Task> = {}): Bot => ({
  id, threadId: `${id}-thread`, name: id[0]!.toUpperCase() + id.slice(1), title: "", description: "", color: "green",
  notifications: true, unread: false, busy: false, section, modelSelection: { instanceId: "test", model: "m" },
  messages: [said(`${id}-1`, `Hello from ${id}`)], tasks: [task(`${id}-thread`, minutesAgo, taskExtra)], ...extra,
});
const room: Group = {
  id: "room", threadId: "room-thread", name: "Launch room", memberIds: ["scout"], messages: [], section: "Work",
  defaultResponder: { kind: "mentions" }, bulletin: "", unread: true, createdAt: 1,
};

const fleet = (): Bot[] => [
  bot("dusk", undefined, 1, { chiefOfStaff: true }, { unread: true }),
  bot("pinny", undefined, 1, { pinned: true }, { unread: true }),
  bot("scout", "Home", 90),
  bot("archivist", "Home", 80),
  bot("courier", "Home", 70),
  bot("planner", "Work", 60),
  bot("helper", "Work", 50),
  bot("scribe", "Work", 40),
  bot("solo", "Side", 30),
];

let state: AppState;
let root: Root;
let host: HTMLDivElement;
let phone = false;
const storage = new Map<string, string>();

function dispatch(action: Action) {
  state = reducer(state, action);
  draw();
}
function draw() {
  const value = { state, dispatch, flushBotPatches: async () => null, refreshInstances: async () => {}, refreshModels: async () => {} };
  act(() => root.render(createElement(BotEditorStore, { value, children: createElement(Sidebar, { open: true, onClose: () => {} }) })));
}
function change(next: (bots: Bot[]) => Bot[]) {
  state = { ...state, bots: next(state.bots) };
  draw();
}
const patchTask = (id: string, patch: Partial<Task>) => (bots: Bot[]) =>
  bots.map((each) => (each.id === id ? { ...each, tasks: each.tasks!.map((one) => ({ ...one, ...patch })) } : each));

const ids = (scope: Element | null) => [...(scope?.querySelectorAll<HTMLElement>("[data-sidebar-bot-row]") ?? [])].map((row) => row.dataset.sidebarBotRow!);
const needsYou = () => document.querySelector("[data-sidebar-needs-you]");
const group = (name: string) => document.querySelector(`[data-sidebar-section-id="${userSectionId(name)}"]`);
const row = (id: string) => document.querySelector<HTMLElement>(`[data-sidebar-bot-row="${id}"]`)!;
const allRows = () => ids(document.body);
const sidebarText = () => document.querySelector("aside")!.textContent ?? "";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  storage.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  phone = false;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: phone && query === PHONE_LAYOUT, media: query, addEventListener() {}, removeEventListener() {} }));
  setLocale("en");
  state = {
    ...initialState, connected: true, hydrated: true, sections: ["Home", "Work", "Side"], bots: fleet(), groups: [room],
    instances: [{ instanceId: "test", driverKind: "codex", displayName: "Test", snapshot: { state: "available" }, models: { default: "m", options: [{ id: "m", label: "M" }] } } as unknown as InstanceInfo],
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  draw();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Needs you in the sidebar", () => {
  it("with nothing waiting there is no Needs you heading, and every bot sits in its group", () => {
    expect(needsYou()).toBeNull();
    expect(sidebarText()).not.toContain("Needs you");
    expect(ids(group("Work"))).toEqual(["planner", "helper", "scribe"]);
  });

  it("a bot that asks a question moves to Needs you, and answering it puts it back in the same place in its group", () => {
    change(patchTask("helper", { activity: "waiting-on-you" }));
    expect(ids(needsYou())).toEqual(["helper"]);
    expect(needsYou()!.textContent).toContain("Needs you");
    expect(ids(group("Work"))).toEqual(["planner", "scribe"]);
    expect(row("helper").querySelector("[data-testid=waiting-dot]")).not.toBeNull();

    change(patchTask("helper", { activity: "idle" }));
    expect(needsYou()).toBeNull();
    expect(ids(group("Work"))).toEqual(["planner", "helper", "scribe"]);
  });

  it("a bot whose turn fails moves to Needs you with today's failed-turn line, and opening its chat puts it back", () => {
    storage.set("duskbot.sidebarNeedsYou", "off");
    change((bots) => bots.map((each) => each.id === "archivist"
      ? { ...each, messages: [...each.messages, { id: "fail", role: "bot", kind: "activity", tool: failedTurnTool("codex exited with code 137"), at: NOW - 5 * MINUTE }] }
      : each));
    change(patchTask("archivist", { unread: true }));
    const todaysLine = row("archivist").getAttribute("aria-description");
    expect(todaysLine).toBeTruthy();

    storage.delete("duskbot.sidebarNeedsYou");
    draw();
    expect(ids(needsYou())).toEqual(["archivist"]);
    expect(row("archivist").getAttribute("aria-description")).toBe(todaysLine);
    expect(ids(group("Home"))).toEqual(["scout", "courier"]);

    act(() => row("archivist").click());
    expect(needsYou()).toBeNull();
    expect(ids(group("Home"))).toEqual(["scout", "archivist", "courier"]);
  });

  it("a bot that finishes while its chat is closed moves to Needs you, and opening the chat puts it back", () => {
    change(patchTask("planner", { unread: true }));
    expect(ids(needsYou())).toEqual(["planner"]);
    expect(row("planner").querySelector("[data-testid=unread-dot]")).not.toBeNull();

    act(() => row("planner").click());
    expect(needsYou()).toBeNull();
    expect(ids(group("Work"))).toEqual(["planner", "helper", "scribe"]);
  });

  it("lists the newest first with how long ago right of the name, and its rows can't be dragged while group rows can", () => {
    change(patchTask("scout", { unread: true }));
    change(patchTask("scribe", { activity: "waiting-on-you" }));
    change(patchTask("courier", { unread: true, updatedAt: NOW - 12 * MINUTE }));
    expect(ids(needsYou())).toEqual(["courier", "scribe", "scout"]);
    expect([...needsYou()!.querySelectorAll("[data-row-ago]")].map((ago) => ago.textContent)).toEqual(["12m", "40m", "2h"]);
    expect(needsYou()!.querySelector("[data-bot-reorder-row]")).toBeNull();
    expect(group("Work")!.querySelector("[data-bot-reorder-row=planner]")).not.toBeNull();
  });

  it("a bot that is only working stays in its group, and no row moves when it starts or stops", () => {
    const before = allRows();
    change(patchTask("helper", { busy: true, activity: "working" }));
    expect(needsYou()).toBeNull();
    expect(allRows()).toEqual(before);
    change(patchTask("helper", { busy: false, activity: "idle" }));
    expect(allRows()).toEqual(before);
  });

  it("keeps the main bot, pinned bots and group chats where they are, and hides a group's heading while its only bot is away", () => {
    change(patchTask("solo", { activity: "waiting-on-you" }));
    expect(ids(needsYou())).toEqual(["solo"]);
    expect(group("Side")).toBeNull();
    expect(document.querySelector("[data-sidebar-tiles] [data-sidebar-bot-row=pinny]")).not.toBeNull();
    expect(ids(needsYou())).not.toContain("dusk");
    expect(group("Work")!.querySelector("[data-sidebar-group-row=room]")).not.toBeNull();

    change(patchTask("solo", { activity: "idle" }));
    expect(ids(group("Side"))).toEqual(["solo"]);
  });

  it("sits below the pinned bots and above the groups on a phone too", () => {
    phone = true;
    change(patchTask("planner", { unread: true }));
    const sections = [...document.querySelectorAll<HTMLElement>("[data-sidebar-needs-you], [data-sidebar-section-id]")]
      .map((element) => element.dataset.sidebarSectionId ?? "needs-you");
    expect(sections.indexOf("needs-you")).toBe(sections.indexOf(PINNED_SECTION_ID) + 1);
    expect(sections.indexOf("needs-you")).toBeLessThan(sections.indexOf(userSectionId("Home")));
    expect(ids(needsYou())).toEqual(["planner"]);
  });

  it.each([false, true])("turning Needs you at the top off gives today's sidebar (phone: %s)", (onPhone) => {
    phone = onPhone;
    change(patchTask("planner", { activity: "waiting-on-you" }));
    change(patchTask("scout", { unread: true }));
    expect(ids(needsYou())).toEqual(["planner", "scout"]);

    const settings = document.createElement("div");
    document.body.append(settings);
    const settingsRoot = createRoot(settings);
    act(() => settingsRoot.render(createElement(NeedsYouTopRow)));
    const toggle = settings.querySelector<HTMLElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    act(() => settingsRoot.unmount());
    settings.remove();
    draw();

    expect(needsYou()).toBeNull();
    expect(ids(group("Work"))).toEqual(["planner", "helper", "scribe"]);
    expect(ids(group("Home"))).toEqual(["scout", "archivist", "courier"]);
  });
});

describe("Bot order", () => {
  const shown = () => document.querySelector('[role="combobox"][aria-label="Bot order"]')!.textContent;
  const mount = () => act(() => root.render(createElement(BotOrderRow)));

  it("is Your order on a fresh install", () => {
    mount();
    expect(shown()).toBe("Your order");
  });

  it("says what the chosen order does, and says it again when the option changes", () => {
    mount();
    const row = () => document.querySelector('[role="combobox"][aria-label="Bot order"]')!.closest("[data-setting-row]")!.textContent;
    expect(row()).toContain("Bots stay where you put them. Drag to reorder.");
    act(() => document.querySelector<HTMLElement>('[role="combobox"][aria-label="Bot order"]')!.click());
    const recent = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === "Recent activity")!;
    act(() => recent.click());
    expect(shown()).toBe("Recent activity");
    expect(row()).toContain("A bot with a new message moves to the top. Pinned bots stay first.");
    expect(row()).not.toContain("Drag to reorder.");
  });

  it("stays Recent activity for a person who picked it", () => {
    storage.set("duskbot.sidebarBotOrder", "recent");
    mount();
    expect(shown()).toBe("Recent activity");
  });
});
