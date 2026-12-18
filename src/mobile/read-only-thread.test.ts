import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { initialState, StoreProvider, type Bot, type InstanceInfo } from "@/state/store";
import { PlatformContext, type MobilePlatform } from "./platform";

vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("document", { documentElement: { dataset: { mobileApp: "android" } } });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});

const { ChatScreen } = await import("./ChatScreen");
afterAll(() => vi.unstubAllGlobals());
afterEach(() => { initialState.instances = []; });

const android = { kind: "android", native: false, glass: false, haptic() {} } as unknown as MobilePlatform;
const engine = { instanceId: "test", driverKind: "codex", displayName: "Test", snapshot: { state: "available" }, models: { default: "m", options: [{ id: "m", label: "Model" }] } } as unknown as InstanceInfo;
const main = { threadId: "main", title: "Our chat", createdAt: 1, busy: false, activity: "idle" as const };
const bot = (subagent?: { status: "running" | "done" }): Bot => ({
  id: "nova", threadId: subagent ? "sub" : "main", name: "Nova", title: "", description: "", color: "green",
  notifications: true, unread: false, busy: false, messages: [], modelSelection: { instanceId: "test", model: "m" },
  tasks: subagent ? [main, { ...main, threadId: "sub", title: "Look into the logs", parent: { botId: "nova", threadId: "main" }, subagent }] : [main],
});
const phoneChat = (of: Bot) => {
  initialState.instances = [engine];
  return renderToStaticMarkup(createElement(PlatformContext, { value: android },
    createElement(StoreProvider, null, createElement(ChatScreen, { bot: of, members: [], onBack() {}, onProfile() {}, onComputer() {} }))));
};

describe("the phone chat", () => {
  it("has the message box in the bot's own chat", () => {
    expect(phoneChat(bot())).toContain("<textarea");
  });

  it("has no message box in an engine subagent's thread, and says in one line why", () => {
    const running = phoneChat(bot({ status: "running" }));
    expect(running).not.toContain("<textarea");
    expect(running).toContain("The subagent is working. You can watch but not write here.");
    const done = phoneChat(bot({ status: "done" }));
    expect(done).not.toContain("<textarea");
    expect(done).toContain("The subagent is done. You can read its work but not write here.");
  });
});
