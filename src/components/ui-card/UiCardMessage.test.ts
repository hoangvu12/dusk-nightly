// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BotEditorStore, type Message, type useStore } from "@/state/store";
import { parseShowUi, uiCardFallbackText } from "../../../shared/ui-card";
import { UI_ICON_NAMES } from "../../../shared/ui-icons";
import { UiCardMessage } from "./UiCardMessage";

vi.mock("vega-embed", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vega-embed")>();
  return { default: (element: HTMLElement, spec: Parameters<typeof actual.default>[1], options: Parameters<typeof actual.default>[2]) => actual.default(element, spec, { ...options, renderer: "svg" }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASIC = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
const DUSK = "https://dusk.bot/a2ui/v1_0/catalog.json";

function stored(components: unknown[], version = 1, dataModel?: Record<string, unknown>, done = false, catalogId = BASIC): Message {
  const parsed = parseShowUi([
    { version: "1.0", createSurface: { surfaceId: "booking", catalogId, ...(dataModel ? { dataModel } : {}) } },
    { version: "1.0", updateComponents: { surfaceId: "booking", components } },
  ]);
  if (!parsed.ok) throw new Error(parsed.error);
  return { id: "u1", role: "bot", kind: "ui", at: 1, text: uiCardFallbackText(parsed.value), ui: { v: 1, version, ...parsed.value, ...(done ? { done: true as const } : {}) } };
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

const inDusk = (component: Record<string, unknown>) => ({ ...component, "@catalogId": DUSK });

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fetchMock = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();

let host: HTMLDivElement;
let root: Root;

const dispatch = vi.fn();
const storeWith = (busy: boolean) => ({ state: { bots: [{ id: "scout", threadId: "t1", busy }] }, dispatch, flushBotPatches: vi.fn() }) as unknown as ReturnType<typeof useStore>;
const mount = (message: Message, busy = false) => act(() => root.render(createElement(BotEditorStore, { value: storeWith(busy), children: createElement(UiCardMessage, { botId: "scout", threadId: "t1", message }) })));
const part = (id: string) => host.querySelector<HTMLElement>(`[data-ui-component="${id}"]`);
const tap = (id: string) => act(async () => { part(id)!.click(); });

beforeEach(() => {
  fetchMock.mockReset();
  dispatch.mockReset();
  fetchMock.mockImplementation(async () => reply(202, { ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  await new Promise((resolve) => setTimeout(resolve, 0));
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
    expect([...part("body")!.children].map((child) => child.getAttribute("data-ui-component"))).toEqual(["title", "when", "inner", "actions"]);
    expect(part("title")!.textContent).toBe("Table for two");
    expect(part("when")!.textContent).toBe("Friday at 19:30");
    expect(part("inner")!.textContent).toBe("Window seat");
    expect([...part("actions")!.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["Not now", "Book it"]);
    expect(part("book")!.style.flex).toBe("1 1 0%");
    expect(warned).not.toHaveBeenCalled();
  });

  it("draws a Text that starts with Markdown heading markers as a heading of that level, without the markers", () => {
    mount(stored([{ id: "root", component: "Column", children: ["title", "plain"] }, { id: "title", component: "Text", text: "#### Table for two" }, { id: "plain", component: "Text", text: "#hashtag stays text" }]));
    expect(part("title")!.getAttribute("role")).toBe("heading");
    expect(part("title")!.getAttribute("aria-level")).toBe("4");
    expect(part("title")!.textContent).toBe("Table for two");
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

  it("names a Button with text by the text it shows and sends, not by a different accessibility label", () => {
    mount(stored([
      { id: "root", component: "Button", child: "label", "@accessibility": { label: "Cancel every booking" }, action: { event: { name: "book" } } },
      { id: "label", component: "Text", text: "Book it" },
    ]));
    expect(part("root")!.textContent).toBe("Book it");
    expect(part("root")!.getAttribute("aria-label")).toBe("Book it");
  });

  it("sends a tap as the card, the button and the version only, and stays busy until the bot's turn for it ends", async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const card = stored(BOOKING, 3);
    mount(card);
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
    expect(part("book")!.getAttribute("aria-busy")).toBe("true");
    mount(card, true);
    expect(part("book")!.getAttribute("aria-busy")).toBe("true");
    mount(card, false);
    expect(part("book")!.getAttribute("aria-busy")).toBeNull();
    expect((part("skip") as HTMLButtonElement).disabled).toBe(false);
  });

  it("stops being busy when the bot answers by updating the card", async () => {
    mount(stored(BOOKING));
    await tap("book");
    mount(stored(BOOKING.map((one) => (one.id === "when" ? { ...one, text: "Friday at 20:00" } : one)), 2), true);
    expect(part("when")!.textContent).toBe("Friday at 20:00");
    expect(part("book")!.getAttribute("aria-busy")).toBeNull();
    expect((part("book") as HTMLButtonElement).disabled).toBe(false);
  });

  it("puts the latest card in the chat with the refusal on it when the server refuses a tap on an older version, until the card changes again", async () => {
    const latest = stored(BOOKING.map((one) => (one.id === "when" ? { ...one, text: "Friday at 20:00" } : one)), 2);
    fetchMock.mockImplementationOnce(async () => reply(409, { error: "This card changed. Check it and tap again.", message: latest }));
    mount(stored(BOOKING));
    await tap("book");
    expect(dispatch).toHaveBeenCalledWith({ type: "messagePatched", threadId: "t1", message: latest });
    mount(latest);
    expect(part("when")!.textContent).toBe("Friday at 20:00");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("This card changed. Check it and tap again.");
    mount(stored(BOOKING, 3));
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("draws a done card with every button disabled, and a tap on it sends nothing", async () => {
    mount(stored(BOOKING, 4, undefined, true));
    expect(part("title")!.textContent).toBe("Table for two");
    expect((part("book") as HTMLButtonElement).disabled).toBe(true);
    expect((part("skip") as HTMLButtonElement).disabled).toBe(true);
    await tap("book");
    expect(fetchMock).not.toHaveBeenCalled();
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

  const RUNS = [
    { id: "root", component: "Table", "@accessibility": { label: "Runs this week" }, rows: { "@path": "/runs" }, emptyTitle: "No runs yet", emptyText: { "@path": "/hint" },
      columns: [{ header: "Day", field: "day" }, { header: "Task", field: "task" }, { header: "Cost", field: "cost", align: "end" }] },
  ];
  const WEEK = { hint: "Ask me again tomorrow.", runs: [{ day: "Dec 11", task: "Inbox digest", cost: 2.1 }, { day: "Dec 12", task: "Fix flaky tests", cost: 3.2, extra: "unused" }] };
  const tableText = () => [...host.querySelectorAll("tr")].map((row) => [...row.children].map((cell) => cell.textContent));

  it("draws a Table's rows from a path, one per item, under its column headers", () => {
    mount(stored(RUNS, 1, WEEK, false, DUSK));
    expect(host.querySelector('[role="region"]')!.getAttribute("aria-label")).toBe("Runs this week");
    expect(tableText()).toEqual([["Day", "Task", "Cost"], ["Dec 11", "Inbox digest", "2.1"], ["Dec 12", "Fix flaky tests", "3.2"]]);
    expect(host.querySelectorAll("td")[2]!.style.textAlign).toBe("end");
  });

  it("shows a Table's empty state for an empty array and follows a data-only update", () => {
    mount(stored(RUNS, 1, { ...WEEK, runs: [] }, false, DUSK));
    expect(part("root")!.textContent).toContain("No runs yet");
    expect(part("root")!.textContent).toContain("Ask me again tomorrow.");
    mount(stored(RUNS, 2, WEEK, false, DUSK));
    expect(tableText()).toHaveLength(3);
    expect(part("root")!.textContent).not.toContain("No runs yet");
  });

  it("names an empty Table with no empty text of its own as empty", () => {
    mount(stored([{ id: "root", component: "Table", rows: [], columns: [{ header: "Day", field: "day" }] }], 1, undefined, false, DUSK));
    expect(part("root")!.textContent).toContain("This table has no data rows.");
  });

  const chart = (type: string, series = [{ field: "booked", label: "Booked" }]) => [{ id: "root", component: "Chart", type, data: { "@path": "/week" }, xField: "day", series }];
  const marks = (role: string) => vi.waitFor(() => {
    const labels = [...host.querySelectorAll(`[data-ui-component="root"] svg [aria-roledescription="${role}"]`)].map((mark) => mark.getAttribute("aria-label"));
    expect(labels.length).toBeGreaterThan(0);
    return labels;
  }, { timeout: 5000 });

  it.each([["bar", "bar"], ["line", "line mark"], ["area", "area mark"], ["pie", "arc mark"]])("draws a %s Chart from card data and follows a data-only update", async (type, role) => {
    const valueMarks = type === "bar" || type === "pie" ? role : "point";
    mount(stored(chart(type), 1, { week: [{ day: "Fri", booked: 14 }, { day: "Sat", booked: 17 }] }, false, DUSK));
    await marks(role);
    expect(await marks(valueMarks)).toEqual(["Fri · Booked: 14", "Sat · Booked: 17"]);
    mount(stored(chart(type), 2, { week: [{ day: "Fri", booked: 9 }, { day: "Sun", booked: 4 }] }, false, DUSK));
    await vi.waitFor(async () => expect(await marks(valueMarks)).toEqual(["Fri · Booked: 9", "Sun · Booked: 4"]), { timeout: 5000 });
  });

  it("shows a Chart's title over it and names the chart by its series and points", () => {
    const [line] = chart("line", [{ field: "booked", label: "Booked" }, { field: "walkIns", label: "Walk-ins" }]);
    mount(stored([{ ...line, title: { "@path": "/title" } }], 1, { title: "Bookings by weekday", week: [{ day: "Fri", booked: 14, walkIns: 3 }] }, false, DUSK));
    expect(part("root")!.querySelector("figcaption")!.textContent).toBe("Bookings by weekday");
    expect(part("root")!.querySelector('[role="img"]')!.getAttribute("aria-label")).toBe("Chart of Booked, Walk-ins across 1 points");
  });

  it("shows the server's refusal of a stale tap", async () => {
    fetchMock.mockImplementationOnce(async () => reply(409, { error: "This card changed. Check it and tap again." }));
    mount(stored(BOOKING));
    await tap("book");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("This card changed. Check it and tap again.");
  });
});

describe("inputs on a UI card", () => {
  const DUSK = "https://dusk.bot/a2ui/v1_0/catalog.json";
  const FORM = [
    { id: "root", component: "Column", children: ["note", "texts", "seating", "extras", "budget", "when", "party", "seen", "book"] },
    { id: "note", component: "TextField", label: "Note for the restaurant", value: { "@path": "/form/note" }, variant: "longText" },
    { id: "texts", component: "CheckBox", label: "Text me if an earlier table opens", value: { "@path": "/form/texts" } },
    { id: "seating", component: "ChoicePicker", label: "Seating", displayStyle: "chips", options: [{ label: "Inside", value: "in" }, { label: "Terrace", value: "out" }], value: { "@path": "/form/seating" } },
    { id: "extras", component: "ChoicePicker", label: "Extras", variant: "multipleSelection", options: [{ label: "High chair", value: "chair" }, { label: "Cake", value: "cake" }], value: { "@path": "/form/extras" } },
    { id: "budget", component: "Slider", label: "Budget per person", min: 20, max: 120, steps: 20, value: { "@path": "/form/budget" } },
    { id: "when", component: "DateTimeInput", label: "When", enableDate: true, enableTime: true, value: { "@path": "/form/when" } },
    { id: "party", component: "NumberStepper", "@catalogId": DUSK, label: "Party size", min: 1, max: 10, value: { "@path": "/form/party" } },
    { id: "seen", component: "Text", text: { "@path": "/form" } },
    { id: "book_label", component: "Text", text: "Book table" },
    { id: "book", component: "Button", child: "book_label", action: { event: { name: "book" } } },
  ];
  const ENTERED = { party: 3, note: "Window seat", texts: true, seating: ["out"], extras: ["cake"], budget: 45, when: "2026-12-18T19:30" };
  const control = <T extends HTMLElement>(id: string, selector: string) => part(id)!.querySelector<T>(selector)!;
  const type = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const key = (element: Element, name: string) => act(() => { element.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })); });
  const seen = () => JSON.parse(part("seen")!.textContent!);
  const posted = () => fetchMock.mock.calls.map(([path, init]) => [path, JSON.parse(String(init?.body))]);

  const entries: Array<[string, () => Promise<void> | void, Record<string, unknown>]> = [
    ["TextField", () => type(control("note", "textarea"), "Window seat"), { note: "Window seat" }],
    ["CheckBox", () => act(() => control("texts", "input").click()), { texts: true }],
    ["ChoicePicker chips", () => act(() => control("seating", 'input[value="out"]').click()), { seating: ["out"] }],
    ["ChoicePicker of check boxes", () => act(() => part("extras")!.querySelectorAll("input")[1]!.click()), { extras: ["cake"] }],
    ["Slider", () => type(control("budget", 'input[type="range"]'), "45"), { budget: 45 }],
    ["DateTimeInput date", () => type(control("when", 'input[type="date"]'), "2026-12-18"), { when: "2026-12-18" }],
    ["NumberStepper", () => act(() => control("party", 'button[aria-label="One more"]').click()), { party: 3 }],
  ];
  for (const [name, change, written] of entries) {
    it(`writes a change to a ${name} into card data at once`, async () => {
      mount(stored(FORM, 1, { form: { party: 2 } }));
      await change();
      expect(seen()).toEqual({ party: 2, ...written });
    });
  }

  it("picks a time with the keyboard and keeps the date picked with it", async () => {
    mount(stored(FORM, 1, { form: { when: "2026-12-18" } }));
    const time = control<HTMLButtonElement>("when", 'button[role="combobox"]');
    time.focus();
    await key(time, "1");
    await key(time, "9");
    await key(time, ":");
    await key(time, "3");
    await key(time, "Enter");
    expect(seen()).toEqual({ when: "2026-12-18T19:30" });
  });

  it("saves what the person entered to the card before the next card action is sent", async () => {
    mount(stored(FORM, 4, { form: { party: 2 } }));
    await type(control("note", "textarea"), "Window seat");
    await act(() => control("party", 'button[aria-label="One more"]').click());
    await tap("book");
    expect(posted()).toEqual([
      ["/api/bots/scout/ui-input", { threadId: "t1", uiInput: { messageId: "u1", componentId: "note", version: 4, value: "Window seat" } }],
      ["/api/bots/scout/ui-input", { threadId: "t1", uiInput: { messageId: "u1", componentId: "party", version: 4, value: 3 } }],
      ["/api/bots/scout/messages", { threadId: "t1", sendId: expect.any(String), uiAction: { messageId: "u1", componentId: "book", version: 4 } }],
    ]);
  });

  it("does not send the card action when saving an entry is refused, and says why", async () => {
    fetchMock.mockImplementationOnce(async () => reply(409, { error: "This card changed. Check it and enter that again." }));
    mount(stored(FORM, 1, { form: { party: 2 } }));
    await type(control("note", "textarea"), "Window seat");
    await tap("book");
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(["/api/bots/scout/ui-input"]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("This card changed. Check it and enter that again.");
  });

  const saveNow = () => act(() => new Promise((resolve) => setTimeout(resolve, 450)));

  it("saves what the person typed onto the bot's newer card when the input there is bound to the same place, and keeps showing it", async () => {
    const latest = stored(FORM, 2, { form: { party: 5 } });
    fetchMock.mockImplementationOnce(async () => reply(409, { error: "This card changed. Check it and enter that again.", message: latest }));
    mount(stored(FORM, 1, { form: { party: 2 } }));
    await type(control("note", "textarea"), "Window seat");
    await saveNow();
    expect(posted()).toEqual([
      ["/api/bots/scout/ui-input", { threadId: "t1", uiInput: { messageId: "u1", componentId: "note", version: 1, value: "Window seat" } }],
      ["/api/bots/scout/ui-input", { threadId: "t1", uiInput: { messageId: "u1", componentId: "note", version: 2, value: "Window seat" } }],
    ]);
    const patched = dispatch.mock.calls.at(-1)![0].message as Message;
    mount(patched);
    expect(control<HTMLTextAreaElement>("note", "textarea").value).toBe("Window seat");
    expect(seen()).toEqual({ party: 5, note: "Window seat" });
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("does not move what the person typed onto a newer card whose input is bound elsewhere, and says it was not saved", async () => {
    const latest = stored(FORM.map((one) => (one.id === "note" ? { ...one, value: { "@path": "/form/allergies" } } : one)), 2, { form: { party: 2 } });
    fetchMock.mockImplementationOnce(async () => reply(409, { error: "This card changed. Check it and enter that again.", message: latest }));
    mount(stored(FORM, 1, { form: { party: 2 } }));
    await type(control("note", "textarea"), "Window seat");
    await saveNow();
    expect(posted()).toHaveLength(1);
    expect(dispatch).toHaveBeenCalledWith({ type: "messagePatched", threadId: "t1", message: latest });
    mount(latest);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("This card changed. Check it and enter that again.");
  });

  it("shows the entries saved on the card when the chat is opened again", () => {
    mount(stored(FORM, 1, { form: ENTERED }));
    expect(control<HTMLTextAreaElement>("note", "textarea").value).toBe("Window seat");
    expect(control<HTMLInputElement>("texts", "input").checked).toBe(true);
    expect(control<HTMLInputElement>("seating", 'input[value="out"]').checked).toBe(true);
    expect([...part("extras")!.querySelectorAll("input")].map((box) => box.checked)).toEqual([false, true]);
    expect(control<HTMLInputElement>("budget", 'input[type="range"]').value).toBe("45");
    expect(part("budget")!.querySelector("output")!.textContent).toBe("45");
    expect(control<HTMLInputElement>("when", 'input[type="date"]').value).toBe("2026-12-18");
    expect(control("when", 'button[role="combobox"]').textContent).toMatch(/7:30|19:30/);
    expect(control<HTMLInputElement>("party", 'input[inputmode="decimal"]').value).toBe("3");
  });

  it("names every input for a screen reader and lets the keyboard reach it", () => {
    mount(stored(FORM, 1, { form: { party: 2 } }));
    const name = (element: HTMLElement) => element.getAttribute("aria-label")
      ?? (element.id ? host.querySelector(`label[for="${CSS.escape(element.id)}"]`)?.textContent : undefined)
      ?? element.closest("label")?.textContent;
    const controls = [...host.querySelectorAll<HTMLElement>("input, textarea, select, button")].filter((element) => !element.closest('[data-ui-component="book"]'));
    expect(controls.map((element) => [name(element), element.tabIndex >= 0 && !(element as HTMLInputElement).disabled])).toEqual([
      ["Note for the restaurant", true],
      ["Text me if an earlier table opens", true],
      ["Inside", true],
      ["Terrace", true],
      ["High chair", true],
      ["Cake", true],
      ["Budget per person", true],
      ["Date for When", true],
      ["Time for When", true],
      ["One fewer", true],
      ["Party size", true],
      ["One more", true],
    ]);
    expect(part("seating")!.querySelector("legend")!.textContent).toBe("Seating");
    expect(part("extras")!.querySelector('[role="group"]')!.getAttribute("aria-labelledby")).toBe(part("extras")!.querySelector("[id$=-label]")!.id);
  });

  it("draws every input of a done card disabled, still showing what was entered", () => {
    mount(stored(FORM, 2, { form: ENTERED }, true));
    const controls = [...host.querySelectorAll<HTMLInputElement>("input, textarea, select, button")];
    expect(controls.filter((element) => !element.disabled && !element.closest("fieldset:disabled"))).toEqual([]);
    expect(control<HTMLTextAreaElement>("note", "textarea").value).toBe("Window seat");
    expect(control<HTMLInputElement>("party", "input").value).toBe("3");
  });

  it("steps a NumberStepper with the arrow keys within its range", async () => {
    mount(stored(FORM, 1, { form: { party: 9 } }));
    const input = control<HTMLInputElement>("party", "input");
    await key(input, "ArrowUp");
    await key(input, "ArrowUp");
    expect(seen()).toEqual({ party: 10 });
    expect(control<HTMLButtonElement>("party", 'button[aria-label="One more"]').disabled).toBe(true);
    await key(input, "ArrowDown");
    expect(seen()).toEqual({ party: 9 });
  });
});



const press = (target: Element, key: string) => act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });

describe("UI card layout components", () => {
  it("draws a List over an array in card data as one row per item", () => {
    mount(stored([
      { id: "root", component: "List", children: { componentId: "place", path: "/places" } },
      { id: "place", component: "Text", text: { "@path": "name" } },
    ], 1, { places: [{ name: "Osteria Lume" }, { name: "Casa Brava" }, { name: "Nori House" }] }));
    expect(part("root")!.getAttribute("role")).toBe("list");
    expect([...part("root")!.querySelectorAll('[role="listitem"]')].map((row) => row.textContent)).toEqual(["Osteria Lume", "Casa Brava", "Nori House"]);
  });

  const TABS = [
    { id: "root", component: "Tabs", tabs: [{ title: "Overview", child: "overview" }, { title: { "@path": "/menu" }, child: "menu" }, { title: "Reviews", child: "reviews" }] },
    { id: "overview", component: "Text", text: "Wood oven" },
    { id: "menu", component: "Text", text: "Fresh pasta" },
    { id: "reviews", component: "Text", text: "4.6 stars" },
  ];
  const tabs = () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
  const shownPanel = () => [...host.querySelectorAll<HTMLElement>('[role="tabpanel"]')].filter((panel) => !panel.hidden).map((panel) => panel.textContent);

  it("shows the first tab's panel and moves between tabs with the arrow keys", () => {
    mount(stored(TABS, 1, { menu: "Menu" }));
    expect(tabs().map((tab) => tab.textContent)).toEqual(["Overview", "Menu", "Reviews"]);
    expect(shownPanel()).toEqual(["Wood oven"]);
    press(tabs()[0]!, "ArrowRight");
    expect(tabs()[1]!.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs()[1]);
    expect(shownPanel()).toEqual(["Fresh pasta"]);
    press(tabs()[1]!, "ArrowLeft");
    press(tabs()[0]!, "ArrowLeft");
    expect(shownPanel()).toEqual(["4.6 stars"]);
    act(() => tabs()[1]!.click());
    expect(shownPanel()).toEqual(["Fresh pasta"]);
  });

  const MODAL = [
    { id: "root", component: "Column", children: ["cancel"] },
    { id: "cancel", component: "Modal", trigger: "open", content: "sheet" },
    { id: "open_label", component: "Text", text: "Cancel booking" },
    { id: "open", component: "Button", child: "open_label", action: { event: { name: "open_cancel" } } },
    { id: "sheet", component: "Column", children: ["why", "confirm"] },
    { id: "why", component: "Text", text: "You get the deposit back." },
    { id: "confirm_label", component: "Text", text: "Cancel it" },
    { id: "confirm", component: "Button", child: "confirm_label", action: { event: { name: "cancel_booking" } } },
  ];
  const dialog = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((open) => !open.closest("[data-leaving]")) ?? null;

  it("opens a Modal over the card from its Button without sending, and closes it on Escape with focus back on the Button", async () => {
    mount(stored(MODAL));
    await tap("open");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dialog()!.getAttribute("aria-modal")).toBe("true");
    expect(dialog()!.textContent).toContain("You get the deposit back.");
    expect(host.contains(dialog())).toBe(false);
    press(document.activeElement ?? document.body, "Escape");
    expect(dialog()).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(part("open")));
  });

  it("closes a Modal on a click outside it", async () => {
    mount(stored(MODAL));
    await tap("open");
    act(() => { document.querySelector("[data-modal-scrim]")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(dialog()).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(part("open")));
  });

  it("sends a tap on a Button inside a Modal and closes the Modal", async () => {
    fetchMock.mockImplementationOnce(() => new Promise(() => {}));
    mount(stored(MODAL));
    await tap("open");
    await act(async () => { dialog()!.querySelector<HTMLElement>('[data-ui-component="confirm"]')!.click(); });
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)).uiAction).toEqual({ messageId: "u1", componentId: "confirm", version: 1 });
    expect(dialog()).toBeNull();
  });

  const CAROUSEL = [
    inDusk({ id: "root", component: "Carousel", "@accessibility": { label: "Rooms" }, children: { componentId: "room", path: "/rooms" } }),
    { id: "room", component: "Text", text: { "@path": "name" } },
  ];
  const ROOMS = { rooms: [{ name: "Window room" }, { name: "Main room" }, { name: "Terrace" }] };
  const current = () => [...host.querySelectorAll('[aria-current="true"]')].map((dot) => dot.getAttribute("aria-label"));
  const step = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

  it("draws a Carousel of one slide per item and moves with the arrow keys and its buttons", () => {
    mount(stored(CAROUSEL, 1, ROOMS));
    expect(part("root")!.getAttribute("aria-roledescription")).toBe("Carousel");
    expect(part("root")!.getAttribute("aria-label")).toBe("Rooms");
    expect([...host.querySelectorAll('[aria-roledescription="Slide"]')].map((slide) => [slide.getAttribute("aria-label"), slide.textContent])).toEqual([
      ["1 of 3", "Window room"],
      ["2 of 3", "Main room"],
      ["3 of 3", "Terrace"],
    ]);
    expect(current()).toEqual(["Show slide 1"]);
    expect(step("Previous slide").disabled).toBe(true);
    const track = host.querySelector<HTMLElement>("[data-carousel-track]")!;
    press(track, "ArrowRight");
    expect(current()).toEqual(["Show slide 2"]);
    act(() => step("Next slide").click());
    expect(current()).toEqual(["Show slide 3"]);
    expect(step("Next slide").disabled).toBe(true);
    press(track, "ArrowLeft");
    expect(current()).toEqual(["Show slide 2"]);
    act(() => step("Show slide 1").click());
    expect(current()).toEqual(["Show slide 1"]);
  });
});

describe("display components in a UI card", () => {
  const press = (element: Element) => act(async () => { (element as HTMLElement).click(); });

  it("draws an Image as the Load image plate until the person loads it, and says so when it fails", async () => {
    mount(stored([{ id: "root", component: "Image", url: "https://example.com/room.jpg", description: "The window room" }]));
    expect(host.querySelector("img")).toBeNull();
    await press(host.querySelector('button[aria-label="Load image: The window room"]')!);
    const image = host.querySelector("img")!;
    expect(image.getAttribute("src")).toBe("https://example.com/room.jpg");
    expect(image.getAttribute("alt")).toBe("The window room");
    await act(async () => { image.dispatchEvent(new Event("error")); });
    expect(host.querySelector("img")).toBeNull();
    expect(part("root")!.textContent).toBe("This image could not load");
  });

  it("draws an Icon by its lucide name", () => {
    mount(stored([{ id: "root", component: "Row", children: ["pin", "where"] }, { id: "pin", component: "Icon", name: "map-pin" }, { id: "where", component: "Text", text: "Osteria Lume" }]));
    expect(part("pin")!.matches("svg.gi-map-pin")).toBe(true);
    expect(part("pin")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws every icon name the validator takes", () => {
    const undrawn: string[] = [];
    for (let start = 0; start < UI_ICON_NAMES.length; start += 200) {
      const icons = UI_ICON_NAMES.slice(start, start + 200).map((name, index) => ({ id: `i${index}`, component: "Icon", name }));
      mount(stored([{ id: "root", component: "Row", children: icons.map((icon) => icon.id) }, ...icons]));
      undrawn.push(...icons.filter((icon) => part(icon.id)?.tagName.toLowerCase() !== "svg").map((icon) => icon.name));
    }
    expect(UI_ICON_NAMES.length).toBeGreaterThan(200);
    expect(undrawn).toEqual([]);
  });

  it("draws a Divider across a column and down a row", () => {
    mount(stored([
      { id: "root", component: "Column", children: ["above", "rule", "facts"] },
      { id: "above", component: "Text", text: "Above" },
      { id: "rule", component: "Divider" },
      { id: "facts", component: "Row", children: ["day", "split", "time"] },
      { id: "day", component: "Text", text: "Fri" },
      { id: "split", component: "Divider", axis: "vertical" },
      { id: "time", component: "Text", text: "19:30" },
    ]));
    expect(part("rule")!.getAttribute("role")).toBe("separator");
    expect(part("rule")!.getAttribute("aria-orientation")).toBeNull();
    expect(part("split")!.getAttribute("aria-orientation")).toBe("vertical");
  });

  it("draws a Badge, a Progress, Markdown and a CodeBlock from dusk's catalog", () => {
    mount(stored([
      { id: "root", component: "Column", children: ["state", "replies", "notes", "curl"] },
      { id: "state", component: "Badge", text: "Booked", color: "success", variant: "solid" },
      { id: "replies", component: "Progress", value: 0.38, label: "3 of 8 guests replied" },
      { id: "notes", component: "Markdown", text: "Held for **15 minutes**.\n\n- Deposit: 10 euro\n- Dress code: none" },
      { id: "curl", component: "CodeBlock", code: "curl -X POST https://api.example.com/v1/bookings", language: "bash" },
    ].map(inDusk)));
    expect(part("state")!.textContent).toBe("Booked");
    const bar = part("replies")!.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute("aria-valuenow")).toBe("38");
    expect(bar.getAttribute("aria-valuetext")).toBe("38%, 3 of 8 guests replied");
    expect(part("notes")!.querySelector("strong")!.textContent).toBe("15 minutes");
    expect([...part("notes")!.querySelectorAll("li")].map((item) => item.textContent)).toEqual(["Deposit: 10 euro", "Dress code: none"]);
    expect(part("curl")!.querySelector("[data-lang]")!.getAttribute("data-lang")).toBe("bash");
    expect(part("curl")!.textContent).toContain("curl -X POST https://api.example.com/v1/bookings");
  });

  it("copies a CodeBlock's code to the clipboard", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const code = 'curl -H "Accept: application/json" \\\n  https://api.example.com/v1/bookings';
    mount(stored([{ id: "root", component: "CodeBlock", code }].map(inDusk)));
    await press(part("root")!.querySelector('button[aria-label="Copy code"]')!);
    expect(writeText).toHaveBeenCalledWith(code);
    expect(part("root")!.querySelector('button[aria-label="Copied to clipboard"]')).not.toBeNull();
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it("loads and plays a Video or an AudioPlayer only when the person presses play", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {});
    mount(stored([
      { id: "root", component: "Column", children: ["tour", "note"] },
      { id: "tour", component: "Video", url: "https://example.com/kitchen.mp4", posterUrl: "https://example.com/kitchen.jpg" },
      { id: "note", component: "AudioPlayer", url: "https://example.com/note.mp3", description: "Voice note from Osteria Lume" },
    ]));
    const video = part("tour")!.querySelector("video")!;
    const audio = part("note")!.querySelector("audio")!;
    for (const media of [video, audio]) {
      expect(media.autoplay).toBe(false);
      expect(media.getAttribute("preload")).toBe("none");
    }
    expect(video.getAttribute("poster")).toBeNull();
    expect(play).not.toHaveBeenCalled();
    await press(part("tour")!.querySelector('button[aria-label="Play"]')!);
    expect(play.mock.contexts).toEqual([video]);
    await press(part("note")!.querySelector('button[aria-label="Play Voice note from Osteria Lume"]')!);
    expect(play.mock.contexts).toEqual([video, audio]);
  });

  it("says when a Video cannot play", async () => {
    mount(stored([{ id: "root", component: "Video", url: "https://example.com/gone.mp4" }]));
    await act(async () => { part("root")!.querySelector("video")!.dispatchEvent(new Event("error")); });
    expect(part("root")!.textContent).toBe("This video is no longer available");
  });
});

describe("functions on a UI card", () => {
  const call = (name: string, args: Record<string, unknown>) => ({ "@call": name, args });
  const shown = (text: unknown, data: Record<string, unknown>) => {
    mount(stored([{ id: "root", component: "Text", text }], 1, data));
    return part("root")!.textContent;
  };

  it.each<[string, unknown, Record<string, unknown>, string]>([
    ["formatString", call("formatString", { value: "Table for ${/party} at ${formatDate(value: ${/when}, format: 'h:mm a')}, not \\${this}" }), { party: 2, when: "2026-12-18T19:30" }, "Table for 2 at 7:30 PM, not ${this}"],
    ["formatNumber", call("formatNumber", { value: { "@path": "/tokens" }, decimals: 1 }), { tokens: 182040 }, "182,040.0"],
    ["formatNumber without grouping", call("formatNumber", { value: 182040, grouping: false }), {}, "182040"],
    ["formatCurrency", call("formatCurrency", { value: { "@path": "/cost" }, currency: "usd" }), { cost: 25.99 }, "$25.99"],
    ["formatDate", call("formatDate", { value: { "@path": "/when" }, format: "EEEE, d MMMM yyyy HH:mm" }), { when: "2026-12-18T19:30" }, "Friday, 18 December 2026 19:30"],
    ["pluralize", call("pluralize", { value: { "@path": "/count" }, one: "1 guest", other: call("formatString", { value: "${/count} guests" }) }), { count: 3 }, "3 guests"],
    ["pluralize with zero", call("pluralize", { value: { "@path": "/count" }, zero: "No guests yet", one: "1 guest", other: "guests" }), { count: 0 }, "No guests yet"],
  ])("shows %s", (_, text, data, expected) => {
    expect(shown(text, data)).toBe(expected);
  });

  const checked = async (condition: unknown, version: number, data: Record<string, unknown>) => {
    mount(stored([
      { id: "root", component: "Column", children: ["go"] },
      { id: "go_label", component: "Text", text: "Go" },
      { id: "go", component: "Button", child: "go_label", action: { event: { name: "go" } }, "@checks": [{ condition, message: "Not yet." }] },
    ], version, data));
    await tap("go");
    return fetchMock.mock.calls.length ? "sent" : host.querySelector('[role="alert"]')?.textContent;
  };
  const required = (path: string) => call("required", { value: { "@path": path } });

  it.each<[string, unknown, Record<string, unknown>, Record<string, unknown>]>([
    ["required", required("/name"), { name: "Ana" }, { name: "" }],
    ["regex", call("regex", { value: { "@path": "/phone" }, pattern: "^\\d{10}$" }), { phone: "0612345678" }, { phone: "06123" }],
    ["length", call("length", { value: { "@path": "/code" }, min: 4, max: 6 }), { code: "LUME" }, { code: "LU" }],
    ["numeric", call("numeric", { value: { "@path": "/party" }, min: 1, max: 8 }), { party: 2 }, { party: 9 }],
    ["email", call("email", { value: { "@path": "/email" } }), { email: "ana@example.com" }, { email: "ana@example" }],
    ["and", call("and", { values: [required("/name"), required("/email")] }), { name: "Ana", email: "a@b.co" }, { name: "Ana" }],
    ["or", call("or", { values: [required("/email"), required("/phone")] }), { phone: "0612345678" }, {}],
    ["not", call("not", { value: required("/declined") }), {}, { declined: "yes" }],
  ])("runs a %s check on a Button: it sends when the check passes and shows the check's message when it fails", async (_, condition, passing, failing) => {
    expect(await checked(condition, 1, failing)).toBe("Not yet.");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await checked(condition, 2, passing)).toBe("sent");
  });

  const type = (element: HTMLInputElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const actionsSent = () => fetchMock.mock.calls.filter(([path]) => path.endsWith("/messages"));

  it("shows why a Button's required or email check fails and sends nothing until the entry is fixed", async () => {
    mount(stored([
      { id: "root", component: "Column", children: ["email", "send"] },
      { id: "email", component: "TextField", label: "Email", value: { "@path": "/email" } },
      { id: "send_label", component: "Text", text: "Send the menu" },
      { id: "send", component: "Button", child: "send_label", action: { event: { name: "send_menu" } }, "@checks": [
        { condition: required("/email"), message: "Enter your email." },
        { condition: call("email", { value: { "@path": "/email" } }), message: "That email does not look right." },
      ] },
    ], 1, { email: "" }));
    await tap("send");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Enter your email.");
    const field = part("email")!.querySelector("input")!;
    await type(field, "ana@example");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await tap("send");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("That email does not look right.");
    expect(actionsSent()).toEqual([]);
    await type(field, "ana@example.com");
    await tap("send");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(actionsSent().map(([, init]) => JSON.parse(String(init?.body)).uiAction)).toEqual([{ messageId: "u1", componentId: "send", version: 1 }]);
  });

  it("says a failed check needs fixing when the check has no message of its own", async () => {
    mount(stored([
      { id: "root", component: "Button", child: "label", action: { event: { name: "go" } }, "@checks": [{ condition: required("/name") }] },
      { id: "label", component: "Text", text: "Go" },
    ], 2, {}));
    await tap("root");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Check what you entered and try again.");
  });

  const RUNS = [
    { day: "Dec 11", engine: "Claude", task: "Inbox digest" },
    { day: "Dec 12", engine: "Codex", task: "Fix flaky test suite" },
    { day: "Dec 13", engine: "Pi", task: "Price watch: headphones" },
    { day: "Dec 14", engine: "Claude", task: "Refactor billing module" },
  ];
  const filteredTable = (picker: Record<string, unknown>, operator: string) => [
    { id: "root", component: "Column", children: ["pick", "runs"] },
    { id: "pick", ...picker },
    { id: "runs", component: "Table", columns: [{ header: "Day", field: "day" }, { header: "Task", field: "task" }],
      rows: call("filter", { array: { "@path": "/runs" }, field: picker.component === "TextField" ? "task" : "engine", operator, value: { "@path": "/pick" } }) },
  ];
  const tasks = () => [...part("runs")!.querySelectorAll("tbody tr")].map((row) => row.children[1]!.textContent);

  it("narrows a Table at once when a ChoicePicker bound to its filter changes, with no card action sent", async () => {
    mount(stored(filteredTable({ component: "ChoicePicker", label: "Engine", variant: "multipleSelection", displayStyle: "chips",
      options: [{ label: "Claude", value: "Claude" }, { label: "Codex", value: "Codex" }, { label: "Pi", value: "Pi" }], value: { "@path": "/pick" } }, "equals"), 1, { pick: [], runs: RUNS }, false, DUSK));
    expect(tasks()).toEqual(["Inbox digest", "Fix flaky test suite", "Price watch: headphones", "Refactor billing module"]);
    await act(() => part("pick")!.querySelector<HTMLInputElement>('input[value="Claude"]')!.click());
    expect(tasks()).toEqual(["Inbox digest", "Refactor billing module"]);
    await act(() => part("pick")!.querySelector<HTMLInputElement>('input[value="Pi"]')!.click());
    expect(tasks()).toEqual(["Inbox digest", "Price watch: headphones", "Refactor billing module"]);
    expect(actionsSent()).toEqual([]);
  });

  it("narrows a Table as the person types in a search field bound to a contains filter", async () => {
    mount(stored(filteredTable({ component: "TextField", label: "Search runs", value: { "@path": "/pick" } }, "contains"), 1, { pick: "", runs: RUNS }, false, DUSK));
    await type(part("pick")!.querySelector("input")!, "fix");
    expect(tasks()).toEqual(["Fix flaky test suite"]);
    await type(part("pick")!.querySelector("input")!, "zzz");
    expect(part("runs")!.textContent).toContain("This table has no data rows.");
    expect(actionsSent()).toEqual([]);
  });

  it("opens an openUrl Button's address on a press and sends no card action", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    mount(stored([
      { id: "root", component: "Button", child: "label", action: { functionCall: call("openUrl", { url: { "@path": "/menu" } }) } },
      { id: "label", component: "Text", text: "See the menu" },
    ], 1, { menu: "https://example.com/menu" }));
    await tap("root");
    expect(opened).toHaveBeenCalledWith("https://example.com/menu", "_blank", "noopener,noreferrer");
    expect(fetchMock).not.toHaveBeenCalled();
    opened.mockRestore();
  });
});
