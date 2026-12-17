// @vitest-environment happy-dom
import { act, createElement, type Dispatch } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { initialState, StoreProvider, useStore, type Action, type AppState, type BotAnnouncement, type Group } from "@/state/store";
import { useOwnerRecord, type OwnerRecord } from "./owner-record";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listed = {
  id: "scout", threadId: "main", name: "Scout", title: "", unread: false, color: "green",
  modelSelection: { instanceId: "fake", model: "m" }, tasks: [{ threadId: "main", title: "Main", createdAt: 1 }], deviceOffline: false, fromIndex: true,
} as unknown as BotAnnouncement;
const record = { ...listed, fromIndex: undefined, description: "Keeps the ledger", notifications: true, approvalMode: "edits", computer: "vm", threadId: "elsewhere",
  tasks: [{ threadId: "main", title: "Main", createdAt: 1, approvalMode: "full" }, { threadId: "other", title: "Other", createdAt: 2 }] };

afterEach(() => { initialState.bots = []; initialState.groups = []; vi.unstubAllGlobals(); });

async function open(answer: () => Response) {
  initialState.bots = [{ ...listed, messages: [] }];
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (path) => {
    if (path !== "/api/bots/scout") return new Response("{}");
    asked.push(String(path));
    return answer();
  }));
  const seen: { state?: AppState; dispatch?: Dispatch<Action>; record?: OwnerRecord } = {};
  function Panel() {
    const { state, dispatch } = useStore();
    Object.assign(seen, { state, dispatch, record: useOwnerRecord("bot", state.bots[0]) });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(StoreProvider, null, createElement(Panel))));
  await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
  return { asked, seen, root };
}

it("reads a listed bot's settings from its Owner when it opens, and a later Index row keeps them", async () => {
  const { asked, seen, root } = await open(() => new Response(JSON.stringify({ bot: record })));
  expect(asked).toEqual(["/api/bots/scout"]);
  expect(seen.record).toBe("here");
  expect(seen.state!.bots[0]).toMatchObject({ description: "Keeps the ledger", approvalMode: "edits", computer: "vm", threadId: "main" });
  expect(seen.state!.bots[0]!.tasks).toEqual([{ threadId: "main", title: "Main", createdAt: 1, approvalMode: "full" }]);

  act(() => seen.dispatch!({ type: "botPatched", bot: { ...listed, name: "Ranger", unread: true, tasks: [{ threadId: "main", title: "Plans", createdAt: 1 }] } }));
  expect(seen.state!.bots[0]).toMatchObject({ name: "Ranger", unread: true, description: "Keeps the ledger", approvalMode: "edits", computer: "vm" });
  expect(seen.state!.bots[0]!.tasks).toEqual([{ threadId: "main", title: "Plans", createdAt: 1, approvalMode: "full" }]);
  expect(seen.record).toBe("here");
  expect(asked).toHaveLength(1);
  act(() => root.unmount());
});

it("says the settings can't be read while the Owner does not answer", async () => {
  const { seen, root } = await open(() => new Response(JSON.stringify({ error: "Laptop C is offline." }), { status: 503 }));
  expect(seen.record).toBe("unreachable");
  expect(seen.state!.bots[0]).not.toHaveProperty("description");
  act(() => root.unmount());
});

it("reads a listed room's instructions from its Owner, and a later Index row keeps them", async () => {
  const room = { id: "watch", threadId: "room-main", name: "Night watch", memberIds: ["scout"], unread: false, createdAt: 1, fromIndex: true,
    tasks: [{ threadId: "room-main", title: "Main", createdAt: 1 }], messages: [] } as unknown as Group;
  initialState.groups = [room];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (path) => new Response(JSON.stringify(path === "/api/groups/watch"
    ? { group: { ...room, fromIndex: undefined, messages: undefined, bulletin: "Post reports by 6am", description: "Patrols meet here", defaultResponder: { kind: "auto" },
      tasks: [{ threadId: "room-main", title: "Main", createdAt: 1, pinnedCwd: "/work" }] } }
    : {}))));
  const seen: { state?: AppState; dispatch?: Dispatch<Action>; record?: OwnerRecord } = {};
  function Panel() {
    const { state, dispatch } = useStore();
    Object.assign(seen, { state, dispatch, record: useOwnerRecord("group", state.groups[0]) });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(StoreProvider, null, createElement(Panel))));
  await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
  expect(seen.record).toBe("here");
  expect(seen.state!.groups[0]).toMatchObject({ bulletin: "Post reports by 6am", description: "Patrols meet here", defaultResponder: { kind: "auto" } });

  act(() => seen.dispatch!({ type: "groupPatched", group: { ...room, messages: undefined, name: "Watch", unread: true, tasks: [{ threadId: "room-main", title: "Patrols", createdAt: 1 }] } as unknown as Group }));
  expect(seen.state!.groups[0]).toMatchObject({ name: "Watch", unread: true, bulletin: "Post reports by 6am", description: "Patrols meet here" });
  expect(seen.state!.groups[0]!.tasks).toEqual([{ threadId: "room-main", title: "Patrols", createdAt: 1, pinnedCwd: "/work" }]);
  expect(seen.record).toBe("here");
  act(() => root.unmount());
});
