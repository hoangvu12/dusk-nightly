// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Message } from "@/state/store";
import { parseShowUi, uiCardText } from "../../../shared/ui-card";
import { UiCardMessage } from "./UiCardMessage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASIC = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

function stored(components: unknown[], version = 1, dataModel?: Record<string, unknown>): Message {
  const parsed = parseShowUi([
    { version: "1.0", createSurface: { surfaceId: "booking", catalogId: BASIC, ...(dataModel ? { dataModel } : {}) } },
    { version: "1.0", updateComponents: { surfaceId: "booking", components } },
  ]);
  if (!parsed.ok) throw new Error(parsed.error);
  return { id: "u1", role: "bot", kind: "ui", at: 1, text: uiCardText(parsed.value), ui: { v: 1, version, ...parsed.value } };
}

const BOOKING = [
  { id: "root", component: "Card", child: "body" },
  { id: "body", component: "Column", children: ["title", "when", "inner", "actions"] },
  { id: "title", component: "Text", text: "Table for two" },
  { id: "when", component: "Text", text: "Friday at 19:30", variant: "caption" },
  { id: "inner", component: "Card", child: "note" },
  { id: "note", component: "Text", text: "Window seat" },
  { id: "actions", component: "Row", justify: "end", children: ["skip", "book"] },
  { id: "skip_label", component: "Text", text: "Not now" },
  { id: "skip", component: "Button", child: "skip_label", variant: "borderless", action: { event: { name: "skip" } } },
  { id: "book_label", component: "Text", text: "Book it" },
  { id: "book", component: "Button", child: "book_label", variant: "primary", weight: 1, action: { event: { name: "book_table", context: { table: 12 } } } },
];

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fetchMock = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();

let host: HTMLDivElement;
let root: Root;

const mount = (message: Message) => act(() => root.render(createElement(UiCardMessage, { botId: "scout", threadId: "t1", message })));
const part = (id: string) => host.querySelector<HTMLElement>(`[data-ui-component="${id}"]`);
const tap = (id: string) => act(async () => { part(id)!.click(); });

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => reply(202, { ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("a UI card in the chat", () => {
  it("draws Text, Row, Column, Card and Button from the stored card", () => {
    const warned = vi.spyOn(console, "error").mockImplementation(() => {});
    mount(stored(BOOKING));
    const card = host.querySelector('[data-ui-card="u1"]')!;
    expect(card.getAttribute("role")).toBe("group");
    expect(card.getAttribute("aria-label")).toBe("Table for two");
    expect(part("root")).toBeNull();
    expect(part("body")!.className).toContain("flex-col");
    expect([...part("body")!.children].map((child) => child.getAttribute("data-ui-component"))).toEqual(["title", "when", "inner", "actions"]);
    expect(part("title")!.textContent).toBe("Table for two");
    expect(part("when")!.className).toContain("text-ink-tertiary");
    expect(part("inner")!.className).toContain("bg-(--card-fill)");
    expect(part("inner")!.textContent).toBe("Window seat");
    expect(part("actions")!.className).toContain("justify-end");
    expect([...part("actions")!.children].map((child) => child.textContent)).toEqual(["Not now", "Book it"]);
    expect(part("book")!.tagName).toBe("BUTTON");
    expect(part("book")!.className).toContain("bg-ink");
    expect(part("book")!.style.flex).toBe("1 1 0%");
    expect(part("skip")!.className).toContain("text-ink-secondary");
    expect(warned).not.toHaveBeenCalled();
  });

  it("draws a Text that starts with Markdown heading markers as a heading of that level, without the markers", () => {
    mount(stored([{ id: "root", component: "Column", children: ["title", "plain"] }, { id: "title", component: "Text", text: "#### Table for two" }, { id: "plain", component: "Text", text: "#hashtag stays text" }]));
    expect(part("title")!.getAttribute("role")).toBe("heading");
    expect(part("title")!.getAttribute("aria-level")).toBe("4");
    expect(part("title")!.textContent).toBe("Table for two");
    expect(part("title")!.className).toContain("text-[15px] leading-[22px]");
    expect(part("title")!.className).toContain("font-semibold");
    expect(part("plain")!.getAttribute("role")).toBeNull();
    expect(part("plain")!.textContent).toBe("#hashtag stays text");
    expect(host.querySelector("[data-ui-card]")!.getAttribute("aria-label")).toBe("Table for two");
  });

  it("draws a root that is not a Card inside the card's frame", () => {
    mount(stored([{ id: "root", component: "Text", text: "Just this" }]));
    expect(part("root")!.textContent).toBe("Just this");
  });

  it("names an icon-only Button by its accessibility label", () => {
    mount(stored([{ id: "root", component: "Button", child: "dot", "@accessibility": { label: "Refresh" }, action: { event: { name: "refresh" } } }, { id: "dot", component: "Row", children: [] }]));
    expect(part("root")!.getAttribute("aria-label")).toBe("Refresh");
  });

  it("sends a tap as the card, the button and the version only, and is busy until the send is answered", async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    mount(stored(BOOKING, 3));
    await tap("book");
    const [path, init] = fetchMock.mock.calls[0]!;
    expect(path).toBe("/api/bots/scout/messages");
    expect(init?.method).toBe("POST");
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({ threadId: "t1", sendId: expect.any(String), uiAction: { messageId: "u1", componentId: "book", version: 3 } });
    expect(part("book")!.getAttribute("aria-busy")).toBe("true");
    expect((part("skip") as HTMLButtonElement).disabled).toBe(true);
    await tap("skip");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => answer(reply(202, { ok: true })));
    expect(part("book")!.getAttribute("aria-busy")).toBeNull();
    expect((part("skip") as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows a Text bound to a path and follows a data-only update", () => {
    const layout = [{ id: "root", component: "Column", children: ["seats"] }, { id: "seats", component: "Text", text: { "@path": "/table/seats" } }];
    mount(stored(layout, 1, { table: { seats: 2 } }));
    expect(part("seats")!.textContent).toBe("2");
    mount(stored(layout, 2, { table: { seats: 6 } }));
    expect(part("seats")!.textContent).toBe("6");
  });

  const GUESTS = [
    { id: "root", component: "Column", children: ["title", "rows"] },
    { id: "title", component: "Text", text: { "@path": "/title" } },
    { id: "rows", component: "Column", children: { componentId: "row", path: "/guests" } },
    { id: "row", component: "Row", children: ["place", "name", "seat"] },
    { id: "place", component: "Text", text: { "@call": "@index", args: { offset: 1 } } },
    { id: "name", component: "Text", text: { "@path": "name" } },
    { id: "seat_label", component: "Text", text: { "@path": "/action" } },
    { id: "seat", component: "Button", child: "seat_label", action: { event: { name: "seat", context: { guest: { "@path": "name" } } } } },
  ];
  const DINNER = { title: "Dinner", action: "Seat", guests: [{ name: "Ana" }, { name: "Bea" }, { name: "Cy" }] };

  it("draws a template once for each item of the array, with relative paths and @index", () => {
    mount(stored(GUESTS, 1, DINNER));
    expect(part("title")!.textContent).toBe("Dinner");
    expect([...part("rows")!.children].map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([
      ["1", "Ana", "Seat"],
      ["2", "Bea", "Seat"],
      ["3", "Cy", "Seat"],
    ]);
  });

  it("sends a tap on a template row with the row's item", async () => {
    fetchMock.mockImplementationOnce(() => new Promise(() => {}));
    mount(stored(GUESTS, 1, DINNER));
    await act(async () => { host.querySelectorAll<HTMLElement>('[data-ui-component="seat"]')[1]!.click(); });
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)).uiAction).toEqual({ messageId: "u1", componentId: "seat", version: 1, scope: "/guests/1" });
    expect([...host.querySelectorAll('[data-ui-component="seat"]')].map((button) => button.getAttribute("aria-busy"))).toEqual([null, "true", null]);
  });

  it("shows the server's refusal of a stale tap", async () => {
    fetchMock.mockImplementationOnce(async () => reply(409, { error: "This card changed. Check it and tap again." }));
    mount(stored(BOOKING));
    await tap("book");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("This card changed. Check it and tap again.");
  });
});
