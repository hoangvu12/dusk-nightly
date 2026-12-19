// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { LibraryFactView, LibraryView } from "@/lib/memory-library";
import { initialState, StoreContext, type Bot } from "@/state/store";
import { MemoryPage } from "./pages";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const bot = { id: "scout", threadId: "t1", name: "Scout", title: "", description: "", notifications: true, color: "green", unread: false, messages: [],
  modelSelection: { instanceId: "x", model: "x" } } as unknown as Bot;
const fact = (over: Partial<LibraryFactView>): LibraryFactView => ({
  id: "f1", path: "/bot/person/asha", type: "world", kind: "person", name: "Asha", text: "Asha moved to Lisbon", learnedAt: Date.UTC(2026, 11, 1),
  writerName: null, state: "live", ...over,
});
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let view: LibraryView;
let removed: Map<string, LibraryFactView>;
let sent: Array<{ method: string; path: string; body?: unknown }>;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  sent = [];
  removed = new Map();
  view = {
    facts: [fact({}), fact({ id: "f2", path: "/bot/behavior", type: "behavior", kind: null, name: null, text: "Reply in short lines" })],
    shared: [fact({ id: "f3", path: "/user/profile", type: "user_profile", kind: null, name: null, text: "Lives in Porto", writerName: "Nova" })],
    review: [fact({ id: "f4", path: "/bot/profile", type: "profile", kind: null, name: null, text: "Call Asha on Sundays", state: "quarantine" })],
    imported: null,
    rolledBack: false,
  };
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://x");
    const method = init?.method ?? "GET";
    if (method !== "GET") sent.push({ method, path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.pathname.endsWith("/library/digests")) return reply(200, { digests: [] });
    if (method === "DELETE") {
      const gone = view.facts.find((one) => url.pathname.endsWith(`/${one.id}`)) ?? view.review.find((one) => url.pathname.endsWith(`/${one.id}`));
      view = { ...view, facts: view.facts.filter((one) => one !== gone), review: view.review.filter((one) => one !== gone) };
      if (gone) removed.set(`undo-${gone.id}`, gone);
      return reply(200, { fact: gone, undo: `undo-${gone?.id}` });
    }
    const undone = /\/library\/undo\/([\w-]+)$/.exec(url.pathname);
    if (undone) {
      const back = removed.get(undone[1]!);
      if (!back) return reply(404, { error: "It is too late to undo that." });
      removed.delete(undone[1]!);
      view = { ...view, facts: [...view.facts, back] };
      return reply(200, { fact: back });
    }
    if (method === "POST") return reply(200, { ok: true, status: "saved" });
    return reply(200, view);
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const render = async () => {
  const store = { state: { ...initialState, config: {} }, dispatch: vi.fn() } as never;
  await act(async () => { root.render(createElement(StoreContext.Provider, { value: store }, createElement(MemoryPage, { bot, derived: {} as never }))); });
  await settle();
};
const button = (name: string) => [...document.body.querySelectorAll("button")].find((one) => one.textContent === name || one.getAttribute("aria-label") === name);

it("shows rules, the shared profile with who saved it, and people by name", async () => {
  await render();
  const text = host.textContent ?? "";
  for (const line of ["Standing rules", "Reply in short lines", "About you", "Lives in Porto", "Saved by Nova", "People", "Asha moved to Lisbon"]) {
    expect(text).toContain(line);
  }
});

it("forgets a fact by its id and Undo brings that fact back", async () => {
  await render();
  await act(async () => button("Forget “Asha moved to Lisbon”")!.click());
  await settle();
  expect(sent).toEqual([{ method: "DELETE", path: "/api/bots/scout/library/facts/f1", body: undefined }]);
  expect(host.textContent).not.toContain("Asha moved to Lisbon");
  await act(async () => button("Undo")!.click());
  await settle();
  expect(sent.at(-1)).toEqual({ method: "POST", path: "/api/bots/scout/library/undo/undo-f1", body: undefined });
  expect(host.textContent).toContain("Asha moved to Lisbon");
});

it("says so when it is too late to undo", async () => {
  await render();
  await act(async () => button("Forget “Asha moved to Lisbon”")!.click());
  await settle();
  removed.clear();
  await act(async () => button("Undo")!.click());
  await settle();
  expect(document.body.textContent).toContain("Memory changed since, so the note couldn't come back.");
  expect(host.textContent).not.toContain("Asha moved to Lisbon");
});

it("keeps or removes a line waiting for review", async () => {
  await render();
  expect(host.textContent).toContain("Waiting for review");
  await act(async () => button("Keep “Call Asha on Sundays”")!.click());
  await settle();
  expect(sent.at(-1)).toMatchObject({ method: "POST", path: "/api/bots/scout/library/facts/f4/keep" });
  await act(async () => button("Remove “Call Asha on Sundays”")!.click());
  await settle();
  expect(sent.at(-1)).toMatchObject({ method: "DELETE", path: "/api/bots/scout/library/facts/f4" });
});

it("says when there are no updates yet", async () => {
  await render();
  expect(host.textContent).toContain("Updates appear the morning after a day you worked together");
});
