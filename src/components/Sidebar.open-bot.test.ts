// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { BotEditorStore, initialState, reducer, type Action, type AppState, type Bot } from "@/state/store";
import { ArchivedBotsPanel, Sidebar } from "./Sidebar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const left = (id: string, extra: Partial<Bot> = {}): Bot => ({
  id, threadId: `${id}-left`, mainThreadId: `${id}-main`, name: id, title: "", description: "", notifications: true,
  color: "green", unread: false, modelSelection: { instanceId: "fake", model: "m" }, messages: [],
  tasks: [{ threadId: `${id}-left`, title: "routine report", createdAt: 1, unread: true }, { threadId: `${id}-main`, title: "Main chat", createdAt: 2 }],
  ...extra,
});

let state: AppState;
let root: Root;
let host: HTMLDivElement;
let view: () => ReactElement;
const patches: { id: string; body: unknown }[] = [];

function dispatch(action: Action) {
  state = reducer(state, action);
  draw();
}
function draw() {
  const value = { state, dispatch, flushBotPatches: async () => null, refreshInstances: async () => {}, refreshModels: async () => {} };
  act(() => root.render(createElement(BotEditorStore, { value, children: view() })));
}
const opened = () => [state.selectedId, state.revealThread?.threadId];
const button = (label: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find((each) => each.textContent?.trim() === label)!;
const shown = (selector: string) => vi.waitFor(() => {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`${selector} is not shown`);
  return element;
});
const click = async (element: HTMLElement) => {
  await act(async () => {
    element.click();
    await new Promise((settled) => setTimeout(settled, 0));
  });
};

beforeEach(() => {
  setLocale("en");
  patches.length = 0;
  vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
    const id = /\/api\/bots\/([^/?]+)$/.exec(String(url))?.[1];
    if (!id || init?.method !== "PATCH") return new Promise(() => {});
    const body = JSON.parse(String(init.body)) as Partial<Bot>;
    patches.push({ id, body });
    return Response.json({ bot: { ...state.bots.find((bot) => bot.id === id), ...body } });
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("with threads hidden", () => {
  it("opens the next bot after archiving the one on screen, and the archived one again on Undo", async () => {
    state = { ...initialState, connected: true, hydrated: true, bots: [left("scout"), left("atlas")], selectedId: "scout", activeView: "chat" };
    view = () => createElement(Sidebar, { open: true, onClose: () => {} });
    draw();

    const row = document.querySelector<HTMLElement>('[data-sidebar-bot-row="scout"]')!;
    await act(async () => { row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); });
    await click(button("Archive", await shown("[data-bot-menu]")));
    await click(button("Archive", await shown('[role="alertdialog"]')));
    expect(opened()).toEqual(["atlas", "atlas-main"]);
    expect(patches).toEqual([{ id: "scout", body: { hidden: true } }]);

    await click(button("Undo", await shown('[role="status"]')));
    expect(opened()).toEqual(["scout", "scout-main"]);
    expect(state.bots.find((bot) => bot.id === "scout")!.hidden).toBe(false);
  });

  it("opens a bot restored from Archived bots, and the first of all restored", async () => {
    const archived = [left("scout", { hidden: true }), left("atlas", { hidden: true })];
    state = { ...initialState, connected: true, hydrated: true, bots: [left("other"), ...archived], selectedId: "other", activeView: "chat" };
    view = () => createElement(ArchivedBotsPanel, { bots: archived, onClose: () => {}, onRestored: () => {} });
    draw();

    const restore = [...document.querySelectorAll<HTMLElement>("button")]
      .find((each) => each.textContent?.trim() === "Restore" && each.parentElement?.parentElement?.textContent?.includes("atlas"))!;
    await click(restore);
    expect(opened()).toEqual(["atlas", "atlas-main"]);

    await click(button("Restore all"));
    expect(opened()).toEqual(["scout", "scout-main"]);
  });
});
