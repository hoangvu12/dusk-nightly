// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { initialState, StoreProvider, useStore, type AppState, type Bot, type BotAnnouncement } from "@/state/store";
import { SheetHost } from "./SheetHost";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listed = {
  id: "scout", threadId: "main", name: "Scout", title: "", unread: false, color: "green", deviceOffline: false, fromIndex: true,
  modelSelection: { instanceId: "fake", model: "m" }, tasks: [{ threadId: "main", title: "Main", createdAt: 1 }],
} as unknown as BotAnnouncement;
const ownerRecord = { ...listed, fromIndex: undefined, description: "Keeps the ledger", notifications: true, approvalMode: "edits", computer: "vm" } as unknown as Bot;

afterEach(() => { initialState.bots = []; vi.unstubAllGlobals(); document.body.innerHTML = ""; });

it("reads a bot on another Device from its Owner when its phone profile opens, so the profile shows that bot's settings", async () => {
  initialState.bots = [{ ...listed, messages: [] }];
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (path) => {
    if (path !== "/api/bots/scout") return new Response("{}");
    asked.push(String(path));
    return new Response(JSON.stringify({ bot: ownerRecord }));
  }));
  const seen: { state?: AppState } = {};
  function Probe() { seen.state = useStore().state; return null; }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const sheet = createElement(SheetHost, { sheet: { kind: "profile", id: "scout" }, open: true, onClose() {}, onOpenSheet() {}, onOpenChat() {} });
  await act(async () => root.render(createElement(StoreProvider, null, sheet, createElement(Probe))));
  await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });

  expect(asked).toEqual(["/api/bots/scout"]);
  expect(seen.state!.bots[0]).toMatchObject({ description: "Keeps the ledger", approvalMode: "edits", computer: "vm" });
  expect(document.body.textContent).not.toContain("Loading…");
  act(() => root.unmount());
});
