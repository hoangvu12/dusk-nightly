import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Bot, InstanceInfo, Message } from "@/state/store";

vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({
    state: { ...original.initialState, instances: [{ instanceId: "test", driverKind: "codex", displayName: "Test", snapshot: { state: "available" } } as InstanceInfo] },
    dispatch: vi.fn(),
    flushBotPatches: vi.fn(),
  }) };
});
vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useDesktopCapabilities: () => ({ capabilities: { dictation: { available: false }, host: { packaged: true, platform: "other" }, localComputer: { available: false, reasonCode: "cua-driver-unavailable", message: "" } }, ready: true }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("./ModelPicker", () => ({ ModelPicker: () => createElement("span") }));
vi.mock("./ApprovalModeSelector", () => ({ ApprovalModeSelector: () => createElement("span") }));

const { ChatView } = await import("./ChatView");
afterAll(() => vi.unstubAllGlobals());

const bot = (messages: Message[]): Bot => ({
  id: "bot", threadId: "t1", name: "Pepper", title: "", description: "", color: "green",
  notifications: true, unread: false, busy: false, messages,
  modelSelection: { instanceId: "test", model: "m" },
});

const ask: Message = { id: "m1", role: "user", kind: "text", text: "find me a table", at: 1_700_000_000_000 };
const card: Message = {
  id: "u1", role: "bot", kind: "ui", text: "Table for two", at: 1_700_000_000_001,
  ui: { v: 1, version: 1, surfaceId: "booking", components: [{ id: "root", component: "Text", text: "Table for two" }] },
};

describe("UI card rows", () => {
  it("draw the card, and a deleted card is gone from the chat", () => {
    expect(renderToStaticMarkup(createElement(ChatView, { bot: bot([ask, card]) }))).toContain('data-ui-card="u1"');
    const deleted: Message = { ...card, text: "", ui: { v: 1, version: 2, surfaceId: "booking", components: [], deleted: true } };
    const markup = renderToStaticMarkup(createElement(ChatView, { bot: bot([ask, deleted]) }));
    expect(markup).toContain("find me a table");
    expect(markup).not.toContain("data-ui-card");
  });
});
