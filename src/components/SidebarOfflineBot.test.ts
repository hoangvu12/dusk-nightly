import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { initialState, reducer, type AppState, type Bot, type Group } from "@/state/store";

vi.mock("./DesktopCapabilities", () => ({
  useDesktopCapabilities: () => ({}),
}));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({ state: { ...original.initialState, bots: [scout] }, dispatch: vi.fn() }) };
});

import { BotListItem, botRowProps, GroupListItem } from "./Sidebar";

const scout: Bot = {
  id: "scout", threadId: "thread-scout", name: "Scout", title: "", description: "", notifications: true, color: "green", unread: false,
  modelSelection: { instanceId: "claude", model: "test" },
  messages: [{ id: "b1", role: "bot", kind: "text", text: "Repos checked.", at: 1 }] as Bot["messages"],
};

const preview = (text: string) => `<span dir="auto" class="truncate">${text}</span>`;

function rowAfter(...frames: Array<Partial<Bot>>): string {
  const state = frames.reduce<AppState>((current, frame) => reducer(current, { type: "botPatched", bot: { ...scout, ...frame } as Bot }), { ...initialState, bots: [scout] });
  const shown = state.bots.find((bot) => bot.id === scout.id)!;
  return renderToStaticMarkup(createElement(BotListItem, botRowProps(state, vi.fn(), shown, { density: "comfortable", query: "", onMenu: vi.fn() })));
}

describe("a bot on another Device", () => {
  it("stays listed, marked offline, while its Device does not answer", () => {
    const row = rowAfter({ deviceOffline: true });
    expect(row).toContain("Scout");
    expect(row).toContain('data-testid="offline-mark"');
    expect(row).toContain(preview("Offline"));
  });

  it("shows its last reply again once its Device is back", () => {
    const row = rowAfter({ deviceOffline: true }, { deviceOffline: false });
    expect(row).toContain(preview("Repos checked."));
    expect(row).not.toContain("offline-mark");
  });
});

describe("a group chat on another Device", () => {
  const scouts: Group = { id: "scouts", threadId: "thread-scouts", name: "Scouts", memberIds: [scout.id], messages: [], defaultResponder: { kind: "mentions" }, bulletin: "", unread: false, createdAt: 1, description: "Field notes" };
  const groupRow = (deviceOffline: boolean) => renderToStaticMarkup(createElement(GroupListItem, { group: { ...scouts, deviceOffline }, density: "comfortable", onMenu: vi.fn() }));

  it("stays listed, marked offline, while its Device does not answer", () => {
    const row = groupRow(true);
    expect(row).toContain("Scouts");
    expect(row).toContain('data-testid="offline-mark"');
    expect(row).toMatch(/>Offline</);
    expect(row).not.toContain("Field notes");
  });

  it("shows its description again once its Device is back", () => {
    const row = groupRow(false);
    expect(row).toContain("Field notes");
    expect(row).not.toContain("offline-mark");
  });
});
