// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, Group } from "@/state/store";
import { restoreComposerDraft } from "@/lib/drafts";

const ENGINE = "claude-3f0c2b1e-9d1a-4c55-8a51-0a3a6f1e2b7c";
const spies = vi.hoisted(() => ({ dispatch: vi.fn(), api: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, api: spies.api, useStore: () => ({
    state: { ...original.initialState, bots: [bot], instances: [{
      instanceId: ENGINE, driverKind: "claudeAgent", displayName: "Claude", capabilities: { agentsMcp: true },
    }] },
    dispatch: spies.dispatch,
  }) };
});
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("@/lib/use-slash-skills", () => ({ useSlashSkills: () => [] }));
vi.mock("./CallView", () => ({ CallButton: () => null }));

import { Composer } from "./Composer";

let bot: Bot;
const draftId = "bot:cmd-bot:cmd-thread";

describe("chat commands in the composer", () => {
  let root: Root;
  let container: HTMLDivElement;

  const render = (busy = false) => {
    bot = {
      id: "cmd-bot", threadId: "cmd-thread", name: "Atlas", title: "", description: "",
      color: "blue", notifications: false, unread: false, busy, messages: [],
      modelSelection: { instanceId: ENGINE, model: "fake" },
    };
    flushSync(() => root.render(createElement(Composer, { bot })));
  };
  const input = () => container.querySelector("textarea")!;
  const fill = (text: string) => {
    flushSync(() => restoreComposerDraft(draftId, { text, attachments: [] }));
    input().setSelectionRange(text.length, text.length);
    flushSync(() => input().dispatchEvent(new KeyboardEvent("keyup", { key: "x", bubbles: true })));
  };
  const enter = () => flushSync(() => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  const actions = () => spies.dispatch.mock.calls.map(([action]) => action as { type: string });
  const options = () => [...document.body.querySelectorAll<HTMLElement>('[role="option"]')];

  beforeEach(() => {
    spies.dispatch.mockClear();
    spies.api.mockClear();
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    restoreComposerDraft(draftId, { text: "", attachments: [] });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    render();
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    container.remove();
    restoreComposerDraft(draftId, { text: "", attachments: [] });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const dialog = () => document.body.querySelector<HTMLElement>('[role="alertdialog"]');
  const dialogButton = (label: string) => [...dialog()!.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!;
  const asked = () => vi.waitFor(() => expect(dialog()?.textContent).toContain("Reset this conversation?"));
  const resetCall = ["/api/bots/cmd-bot/clear", { method: "POST", body: JSON.stringify({ threadId: "cmd-thread" }) }];

  it.each(["/clear", "/new", "/reset"])("asks before resetting on %s, sends nothing and empties the field", async (text) => {
    fill(text);
    enter();
    await asked();
    expect(document.activeElement).toBe(dialogButton("Cancel"));
    expect(spies.api).not.toHaveBeenCalled();
    expect(actions().some((action) => action.type === "send" || action.type === "newTask")).toBe(false);
    expect(input().value).toBe("");
    dialogButton("Reset").click();
    await vi.waitFor(() => expect(spies.api).toHaveBeenCalledWith(...resetCall));
    await vi.waitFor(() => expect(dialog()).toBeNull());
  });

  it("leaves the conversation alone when the reset is cancelled", async () => {
    fill("/clear");
    enter();
    await asked();
    dialogButton("Cancel").click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(spies.api).not.toHaveBeenCalled();
  });

  it("asks the same when /clear is picked from the / menu", async () => {
    fill("/cl");
    const row = options().find((option) => option.textContent?.includes("/clear"));
    expect(row?.textContent).toContain("Reset this conversation");
    flushSync(() => row!.click());
    await asked();
    dialogButton("Reset").click();
    await vi.waitFor(() => expect(spies.api).toHaveBeenCalledWith(...resetCall));
    await vi.waitFor(() => expect(dialog()).toBeNull());
  });

  it("says so when the reset is refused", async () => {
    spies.api.mockRejectedValueOnce(new Error("Atlas is still replying"));
    fill("/clear");
    enter();
    await asked();
    dialogButton("Reset").click();
    await vi.waitFor(() => expect(actions().some((action) => action.type === "error")).toBe(true));
    await vi.waitFor(() => expect(dialog()).toBeNull());
  });

  it("sends /new with words after it as an ordinary message", () => {
    fill("/new ideas for the launch");
    enter();
    expect(actions().some((action) => action.type === "newTask")).toBe(false);
    expect(actions().find((action) => action.type === "send")).toMatchObject({ text: "/new ideas for the launch" });
  });

  const mirror = () => container.querySelector<HTMLElement>(".mention-editor-mirror")!;
  const command = () => mirror().querySelector<HTMLElement>(".slash-command");
  const hint = () => mirror().querySelector<HTMLElement>(".slash-hint")?.textContent?.trim();
  const type = (value: string) => {
    flushSync(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input(), value);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("shows a built-in command as plain coloured text, no chip, with its hint after it while its argument is empty", () => {
    for (const [text, name, words] of [["/setup ", "/setup", "What to set up (optional)"], ["/learn ", "/learn", "What to learn (optional)"], ["/goal ", "/goal", "Describe what the bot should finish"]] as const) {
      type(text);
      expect(command()?.textContent, text).toBe(name);
      expect(hint(), text).toBe(words);
      expect(mirror().textContent).toContain(`${text}${words}`);
      type(text.trimEnd());
      expect(command()?.textContent, text).toBe(name);
      expect(hint(), `${text} without its space`).toBeUndefined();
    }
    for (const text of ["/clear", "/clear "]) {
      type(text);
      expect(command()?.textContent, text).toBe("/clear");
      expect(hint(), text).toBeUndefined();
    }
    type("/goal ");
    expect(container.querySelector("[data-goal-chip]")).toBeNull();
    expect(input().value).toBe("/goal ");
  });

  it("colours the command the moment it is complete, and plain text again once a character is deleted", () => {
    type("/goa");
    expect(command()).toBeNull();
    type("/goal");
    expect(command()?.textContent).toBe("/goal");
    type("/goa");
    expect(command()).toBeNull();
    expect(hint()).toBeUndefined();
    type("/goalie");
    expect(command()).toBeNull();
  });

  it("leaves /clear with words after it, and commands that are not at the start, uncoloured", () => {
    type("/clear the table please");
    expect(command()).toBeNull();
    type("tell me about /goal ");
    expect(command()).toBeNull();
  });

  it("sends a /goal typed inline as a goal, with the command in the text", () => {
    type("/goal ship the release");
    input().setSelectionRange(input().value.length, input().value.length);
    enter();
    expect(actions().find((action) => action.type === "send")).toMatchObject({ mode: "goal" });
  });

  it("puts /goal in the field from the menu, as text", () => {
    fill("/go");
    flushSync(() => options().find((option) => option.textContent?.includes("/goal"))!.click());
    expect(input().value).toBe("/goal ");
    expect(command()?.textContent).toBe("/goal");
    expect(container.querySelector("[data-goal-chip]")).toBeNull();
  });

  it("in a room, /new opens a new room conversation and no reset is offered", () => {
    const room: Group = { id: "room", threadId: "room-thread", name: "Launch", memberIds: [bot.id], defaultResponder: { kind: "member", botId: bot.id },
      bulletin: "", unread: false, createdAt: 1, setupCompletedAt: 1, messages: [] };
    flushSync(() => root.render(createElement(Composer, { group: room, members: [bot] })));
    flushSync(() => restoreComposerDraft("group:room:room-thread", { text: "/", attachments: [] }));
    input().setSelectionRange(1, 1);
    flushSync(() => input().dispatchEvent(new KeyboardEvent("keyup", { key: "/", bubbles: true })));
    const labels = options().map((option) => option.querySelector(".truncate")?.textContent);
    expect(labels).toContain("/new");
    expect(labels).not.toContain("/clear");
    flushSync(() => restoreComposerDraft("group:room:room-thread", { text: "/new", attachments: [] }));
    input().setSelectionRange(4, 4);
    flushSync(() => input().dispatchEvent(new KeyboardEvent("keyup", { key: "w", bubbles: true })));
    enter();
    expect(actions()).toContainEqual({ type: "newGroupTask", groupId: "room" });
    expect(actions().some((action) => action.type === "sendGroup")).toBe(false);
    expect(dialog()).toBeNull();
    expect(spies.api).not.toHaveBeenCalled();
    restoreComposerDraft("group:room:room-thread", { text: "", attachments: [] });
  });
});
