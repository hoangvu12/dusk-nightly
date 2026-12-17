import { describe, expect, it } from "vitest";

import { parseShowUi, parseUiUpdate, uiCardAction, type UiCard } from "./ui-card.ts";

const BASIC = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
const DUSK = "https://dusk.bot/a2ui/v1_0/catalog.json";
const CAN_USE = "This card can use Text, Image, Icon, Video, AudioPlayer, Row, Column, List, Card, Tabs, Divider, Modal, Button, TextField, CheckBox, ChoicePicker, Slider, DateTimeInput, and from dusk's catalog Badge, Progress, Markdown, CodeBlock, Table, Chart, Carousel and NumberStepper.";

function card(components: unknown[]): unknown[] {
  return [
    { version: "1.0", createSurface: { surfaceId: "booking", catalogId: BASIC } },
    { version: "1.0", updateComponents: { surfaceId: "booking", components } },
  ];
}

const BOOKING = [
  { id: "root", component: "Card", child: "body" },
  { id: "body", component: "Column", children: ["title", "when", "actions"] },
  { id: "title", component: "Text", text: "Table for two", variant: "h3" },
  { id: "when", component: "Text", text: "Friday at 19:30", variant: "caption" },
  { id: "actions", component: "Row", justify: "end", children: ["skip", "book"] },
  { id: "skip_label", component: "Text", text: "Not now" },
  { id: "skip", component: "Button", child: "skip_label", variant: "borderless", action: { event: { name: "skip" } } },
  { id: "book_label", component: "Text", text: "Book it" },
  { id: "book", component: "Button", child: "book_label", variant: "primary", action: { event: { name: "book_table", context: { table: 12 } } } },
];

function refusal(messages: unknown): string {
  const result = parseShowUi(messages);
  expect(result.ok).toBe(false);
  return result.ok ? "" : result.error;
}

describe("parseShowUi", () => {
  it("takes a createSurface and its updateComponents as one card", () => {
    const result = parseShowUi(card(BOOKING.map((one) => (one.id === "title" ? { ...one, variant: "body" } : one))));
    expect(result).toEqual({
      ok: true,
      value: {
        surfaceId: "booking",
        catalogId: BASIC,
        components: BOOKING.map((one) => (one.id === "title" ? { ...one, variant: "body" } : one)),
      },
    });
  });

  it("names a field value the catalog does not have", () => {
    expect(refusal(card(BOOKING))).toBe('component "title": variant must be one of caption, body; got "h3".');
  });

  it("names an unknown component", () => {
    expect(refusal(card([{ id: "root", component: "Spinner" }]))).toBe(`component "root": unknown component "Spinner". ${CAN_USE}`);
  });

  it("refuses an icon name dusk cannot draw and takes a lucide one", () => {
    expect(refusal(card([{ id: "root", component: "Icon", name: "utensils" }]))).toMatch(/^component "root": name "utensils" is not an icon this card can draw; use a lucide name: alarm-clock, .*, map-pin, .*, zoom-out\.$/);
    expect(refusal(card([{ id: "root", component: "Icon", name: "locationOn" }]))).toMatch(/^component "root": name "locationOn" is not an icon/);
    expect(parseShowUi(card([{ id: "root", component: "Icon", name: "map-pin" }])).ok).toBe(true);
  });

  it("takes dusk's extra components only from dusk's catalog, on the surface or the component", () => {
    const badge = { id: "root", component: "Badge", text: "Booked", color: "success" };
    expect(refusal(card([badge]))).toBe(`component "root": "Badge" is in dusk's catalog; set catalogId on createSurface, or @catalogId on this component, to ${DUSK}.`);
    expect(parseShowUi(card([{ ...badge, "@catalogId": DUSK }])).ok).toBe(true);
    expect(parseShowUi([
      { version: "1.0", createSurface: { surfaceId: "booking", catalogId: DUSK } },
      { version: "1.0", updateComponents: { surfaceId: "booking", components: [{ id: "root", component: "Column", children: ["badge"] }, { ...badge, id: "badge" }] } },
    ]).ok).toBe(true);
  });

  it("takes media only from https addresses", () => {
    expect(refusal(card([{ id: "root", component: "Image", url: "http://example.com/room.jpg" }]))).toBe('component "root": url must be an https:// address.');
    expect(refusal(card([{ id: "root", component: "Video", url: "https://example.com/a.mp4", posterUrl: "file:///etc/passwd" }]))).toBe('component "root": posterUrl must be an https:// address.');
  });

  it("refuses a Progress value outside 0 to 1", () => {
    expect(refusal(card([{ id: "root", component: "Progress", value: 38, "@catalogId": DUSK }]))).toBe('component "root": value must be a number from 0 to 1; got 38.');
  });

  it("names a missing child", () => {
    expect(refusal(card([{ id: "root", component: "Column", children: ["hello", "ghost"] }, { id: "hello", component: "Text", text: "Hi" }])))
      .toBe('component "root": child "ghost" is not a component in this card.');
  });

  it("names a cycle", () => {
    expect(refusal(card([
      { id: "root", component: "Card", child: "inner" },
      { id: "inner", component: "Column", children: ["root"] },
    ]))).toBe("components form a cycle: root > inner > root.");
  });

  it("refuses a card over the size limit", () => {
    expect(refusal(card([{ id: "root", component: "Text", text: "x".repeat(40_000) }]))).toMatch(/^the card is \d+ bytes; the limit is 32000\.$/);
  });

  it("refuses a card that draws more than 250 components", () => {
    const leaves = Array.from({ length: 300 }, (_, index) => ({ id: `t${index}`, component: "Text", text: "." }));
    expect(refusal(card([{ id: "root", component: "Column", children: leaves.map((leaf) => leaf.id) }, ...leaves])))
      .toBe("the card draws more than 250 components; the limit is 250.");
  });

  it("counts a component shown in many places once per place", () => {
    const fan = (id: string, child: string) => ({ id, component: "Row", children: Array.from({ length: 8 }, () => child) });
    expect(refusal(card([fan("root", "a"), fan("a", "b"), fan("b", "c"), { id: "c", component: "Text", text: "." }])))
      .toBe("the card draws more than 250 components; the limit is 250.");
  });

  it("refuses a card nested deeper than 10", () => {
    const chain = Array.from({ length: 12 }, (_, index) => ({ id: index === 0 ? "root" : `c${index}`, component: "Card", child: `c${index + 1}` }));
    expect(refusal(card([...chain, { id: "c12", component: "Text", text: "deep" }]))).toBe("the card nests deeper than 10 levels.");
  });

  it("refuses messages that are not A2UI v1.0", () => {
    expect(refusal([{ version: "0.9", createSurface: { surfaceId: "s" } }])).toBe('messages[0].version: must be "1.0".');
  });
});

describe("parseUiUpdate", () => {
  const shown: UiCard = { surfaceId: "booking", catalogId: BASIC, components: BOOKING.map((one) => (one.id === "title" ? { ...one, variant: "body" } : one)) as UiCard["components"] };
  const change = (components: unknown[]) => [{ version: "1.0", updateComponents: { surfaceId: "booking", components } }];
  const refused = (messages: unknown): string => {
    const result = parseUiUpdate(shown, messages);
    expect(result.ok).toBe(false);
    return result.ok ? "" : result.error;
  };

  it("replaces the components it names by id and adds the new ones", () => {
    const when = { id: "when", component: "Text", text: "Friday at 20:00" };
    const note = { id: "note", component: "Text", text: "Window seat" };
    const body = { id: "body", component: "Column", children: ["title", "when", "note", "actions"] };
    const result = parseUiUpdate(shown, change([when, note, body]));
    expect(result).toEqual({ ok: true, value: { ...shown, components: [...shown.components.map((one) => (one.id === "when" ? when : one.id === "body" ? body : one)), note] } });
  });

  it("checks the card the update makes", () => {
    expect(refused(change([{ id: "body", component: "Column", children: ["ghost"] }]))).toBe('component "body": child "ghost" is not a component in this card.');
    const filler = Array.from({ length: 17 }, (_, index) => ({ id: `t${index}`, component: "Text", text: "x".repeat(1_900) }));
    const grown = parseUiUpdate({ ...shown, components: [...shown.components, ...filler.slice(0, 16)] as UiCard["components"] }, change([filler[16]]));
    expect(grown.ok ? "" : grown.error).toMatch(/^the card is \d+ bytes; the limit is 32000\.$/);
  });

  it("takes a deleteSurface for this card on its own", () => {
    expect(parseUiUpdate(shown, [{ version: "1.0", deleteSurface: { surfaceId: "booking" } }])).toEqual({ ok: true, value: "deleted" });
    expect(refused([{ version: "1.0", deleteSurface: { surfaceId: "other" } }])).toBe('messages[0].deleteSurface.surfaceId: must be "booking", this card\'s surface.');
    expect(refused([...change([{ id: "when", component: "Text", text: "x" }]), { version: "1.0", deleteSurface: { surfaceId: "booking" } }]))
      .toBe("messages[1].deleteSurface: send it on its own.");
  });

  it("refuses a second createSurface and another surface's components", () => {
    expect(refused([{ version: "1.0", createSurface: { surfaceId: "booking", catalogId: BASIC } }]))
      .toBe("messages[0].createSurface: this card is already shown; send updateComponents or updateDataModel to change it, or call show_ui without card_id for a new card.");
    expect(refused([{ version: "1.0", updateComponents: { surfaceId: "other", components: [{ id: "when", component: "Text", text: "x" }] } }]))
      .toBe('messages[0].updateComponents.surfaceId: must be "booking", this card\'s surface.');
  });

  it("applies updateDataModel to the card data the card already has", () => {
    const priced: UiCard = { ...shown, dataModel: { price: "40 euro", party: 2 } };
    const result = parseUiUpdate(priced, [{ version: "1.0", updateDataModel: { surfaceId: "booking", path: "/price", value: "45 euro" } }]);
    expect(result).toEqual({ ok: true, value: { ...shown, dataModel: { price: "45 euro", party: 2 } } });
  });
});

describe("parseShowUi with card data", () => {
  const GUESTS = [
    { id: "root", component: "Column", children: ["title", "rows"] },
    { id: "title", component: "Text", text: { "@path": "/title" } },
    { id: "rows", component: "Column", children: { componentId: "row", path: "/guests" } },
    { id: "row", component: "Row", children: ["place", "name", "seat"] },
    { id: "place", component: "Text", text: { "@call": "@index", args: { offset: 1 } } },
    { id: "name", component: "Text", text: { "@path": "name" } },
    { id: "seat_label", component: "Text", text: "Seat" },
    { id: "seat", component: "Button", child: "seat_label", action: { event: { name: "seat", context: { guest: { "@path": "name" }, table: { "@path": "/table" } } } } },
  ];
  const withData = (components: unknown[], createSurface: Record<string, unknown>, ...updates: unknown[]) => [
    { version: "1.0", createSurface: { surfaceId: "dinner", catalogId: BASIC, ...createSurface } },
    { version: "1.0", updateComponents: { surfaceId: "dinner", components } },
    ...updates.map((update) => ({ version: "1.0", updateDataModel: { surfaceId: "dinner", ...(update as object) } })),
  ];

  it("keeps createSurface's card data with every updateDataModel applied in order, and sendDataModel", () => {
    const result = parseShowUi(withData(GUESTS, { sendDataModel: true, dataModel: { title: "Dinner", table: 4, guests: [{ name: "Ana" }], draft: "x" } },
      { path: "/guests/1", value: { name: "Bea" } },
      { path: "/title", value: "Dinner for two" },
      { path: "/draft", value: null }));
    expect(result).toEqual({
      ok: true,
      value: {
        surfaceId: "dinner", catalogId: BASIC, sendDataModel: true, components: GUESTS,
        dataModel: { title: "Dinner for two", table: 4, guests: [{ name: "Ana" }, { name: "Bea" }] },
      },
    });
  });

  it("replaces all the card data with an updateDataModel without a path", () => {
    const result = parseShowUi(withData(GUESTS, { dataModel: { title: "Old" } }, { value: { title: "New", guests: [] } }));
    expect(result.ok && result.value.dataModel).toEqual({ title: "New", guests: [] });
  });

  it("names a path that is not a JSON Pointer", () => {
    expect(refusal(withData([{ id: "root", component: "Text", text: { "@path": "/guest/na~me" } }], {})))
      .toBe('component "root": text path "/guest/na~me" is not a JSON Pointer; write ~ as ~0 and / inside a key as ~1.');
  });

  it("names a relative path outside a template", () => {
    expect(refusal(withData([{ id: "root", component: "Column", children: ["name"] }, { id: "name", component: "Text", text: { "@path": "name" } }], {})))
      .toBe('component "name": text path "name" is relative, but "name" is not inside a template; start it with /.');
  });

  it("names a relative template path outside a template", () => {
    expect(refusal(withData([{ id: "root", component: "Column", children: { componentId: "row", path: "guests" } }, { id: "row", component: "Text", text: "." }], {})))
      .toBe('component "root": children path "guests" is relative, but "root" is not inside a template; start it with /.');
  });

  it("names a relative context path outside a template", () => {
    expect(refusal(withData([
      { id: "root", component: "Button", child: "label", action: { event: { name: "go", context: { guest: { "@path": "name" } } } } },
      { id: "label", component: "Text", text: "Go" },
    ], {}))).toBe('component "root": action.event.context.guest path "name" is relative, but "root" is not inside a template; start it with /.');
  });

  it("names @index outside a template", () => {
    expect(refusal(withData([{ id: "root", component: "Text", text: { "@call": "@index" } }], {})))
      .toBe('component "root": text @index is only for a component inside a template.');
  });

  it("names an updateDataModel path that is not absolute", () => {
    expect(refusal(withData(GUESTS, { dataModel: {} }, { path: "title", value: "x" })))
      .toBe('messages[2].updateDataModel.path: "title" must start with /.');
  });

  it("counts each row a template draws toward the component limit", () => {
    const guests = Array.from({ length: 100 }, (_, index) => ({ name: `Guest ${index}` }));
    expect(refusal(withData(GUESTS, { dataModel: { guests } }))).toBe("the card draws more than 250 components; the limit is 250.");
  });

  it("refuses a Modal that does not open from a Button", () => {
    expect(refusal(card([
      { id: "root", component: "Modal", trigger: "hint", content: "body" },
      { id: "hint", component: "Text", text: "More" },
      { id: "body", component: "Text", text: "Details" },
    ]))).toBe('component "root": a Modal opens from a Button; trigger "hint" is a Text.');
  });

  it("names an unknown field on a tab", () => {
    expect(refusal(card([{ id: "root", component: "Tabs", tabs: [{ title: "One", child: "one", icon: "x" }] }, { id: "one", component: "Text", text: "1" }])))
      .toBe('component "root": tabs[0] has an unknown field "icon".');
  });

  it("refuses a Button label longer than the button can show on its line, written or drawn from card data", () => {
    const button = (label: unknown) => [{ id: "root", component: "Button", child: "label", action: { event: { name: "go" } } }, { id: "label", component: "Text", text: label }];
    expect(parseShowUi(card(button("x".repeat(80)))).ok).toBe(true);
    expect(refusal(card(button("x".repeat(81)))))
      .toBe('component "root": a Button\'s label is 81 characters; the limit is 80, as the button shows it on one line and sends it as the person\'s request.');
    expect(refusal([
      { version: "1.0", createSurface: { surfaceId: "booking", catalogId: BASIC, dataModel: { go: "y".repeat(120) } } },
      { version: "1.0", updateComponents: { surfaceId: "booking", components: button({ "@path": "/go" }) } },
    ])).toMatch(/^component "root": a Button's label is 120 characters; the limit is 80/);
  });

  it("finds a tapped Button inside a Modal and inside a tab for its card action", () => {
    const parsed = parseShowUi(card([
      { id: "root", component: "Tabs", tabs: [{ title: "Booking", child: "cancel" }, { title: "Extras", child: "wine" }] },
      { id: "cancel", component: "Modal", trigger: "open", content: "confirm" },
      { id: "open_label", component: "Text", text: "Cancel booking" },
      { id: "open", component: "Button", child: "open_label", action: { event: { name: "open" } } },
      { id: "confirm_label", component: "Text", text: "Cancel it" },
      { id: "confirm", component: "Button", child: "confirm_label", action: { event: { name: "cancel_booking" } } },
      { id: "wine_label", component: "Text", text: "Add wine" },
      { id: "wine", component: "Button", child: "wine_label", action: { event: { name: "add_wine" } } },
    ]));
    if (!parsed.ok) throw new Error(parsed.error);
    const stored = { v: 1 as const, version: 2, ...parsed.value };
    const at = new Date(0);
    expect(uiCardAction(stored, { cardId: "m1", componentId: "confirm" }, at)).toMatchObject({ action: { name: "cancel_booking", sourceComponentId: "confirm", version: 2 }, label: "Cancel it" });
    expect(uiCardAction(stored, { cardId: "m1", componentId: "wine" }, at)).toMatchObject({ action: { name: "add_wine" }, label: "Add wine" });
  });

  const dusk = (components: unknown[]) => [
    { version: "1.0", createSurface: { surfaceId: "week", catalogId: DUSK, dataModel: { runs: [] } } },
    { version: "1.0", updateComponents: { surfaceId: "week", components } },
  ];
  const TABLE = { id: "root", component: "Table", rows: { "@path": "/runs" }, columns: [{ header: "Day", field: "day" }] };
  const CHART = { id: "root", component: "Chart", type: "bar", data: { "@path": "/runs" }, xField: "day", series: [{ field: "cost" }] };

  it("takes a Table and a Chart from dusk's catalog", () => {
    expect(parseShowUi(dusk([{ id: "root", component: "Column", children: ["table", "chart"] }, { ...TABLE, id: "table" }, { ...CHART, id: "chart" }])).ok).toBe(true);
    expect(parseShowUi(card([{ ...TABLE, rows: [{ day: "Mon" }], "@catalogId": DUSK }])).ok).toBe(true);
  });

  it("names a Table's bad columns and rows", () => {
    expect(refusal(dusk([{ ...TABLE, columns: [{ header: "Day" }] }]))).toBe('component "root": columns item 0 needs a header and a field, and align may be start, center or end.');
    expect(refusal(dusk([{ ...TABLE, columns: [] }]))).toBe('component "root": columns must be a list of 1 to 8 columns.');
    expect(refusal(dusk([{ ...TABLE, rows: ["Mon"] }]))).toBe('component "root": rows must be a list of row objects or a data binding.');
    expect(refusal(dusk([{ ...TABLE, rows: { "@path": "/ru~ns" } }]))).toBe('component "root": rows path "/ru~ns" is not a JSON Pointer; write ~ as ~0 and / inside a key as ~1.');
  });

  it("names a Chart's bad type and series", () => {
    expect(refusal(dusk([{ ...CHART, type: "radar" }]))).toBe('component "root": type must be one of bar, line, area, pie; got "radar".');
    expect(refusal(dusk([{ ...CHART, series: [] }]))).toBe('component "root": series must be a list of 1 to 4 series, each {field, label?}.');
    expect(refusal(dusk([{ ...CHART, type: "pie", series: [{ field: "cost" }, { field: "tokens" }] }]))).toBe('component "root": a pie Chart has one series.');
  });
});

describe("parseShowUi with inputs", () => {
  const DUSK = "https://dusk.bot/a2ui/v1_0/catalog.json";
  const FORM = [
    { id: "root", component: "Column", children: ["note", "texts", "seating", "budget", "when", "party"] },
    { id: "note", component: "TextField", label: "Note for the restaurant", value: { "@path": "/form/note" }, placeholder: "Allergies, a birthday", variant: "longText" },
    { id: "texts", component: "CheckBox", label: "Text me if an earlier table opens", value: { "@path": "/form/texts" } },
    { id: "seating", component: "ChoicePicker", label: "Seating", variant: "mutuallyExclusive", displayStyle: "chips", options: [{ label: "Inside", value: "in" }, { label: "Terrace", value: "out" }], value: { "@path": "/form/seating" } },
    { id: "budget", component: "Slider", label: "Budget per person", min: 20, max: 120, steps: 20, value: { "@path": "/form/budget" } },
    { id: "when", component: "DateTimeInput", label: "When", enableDate: true, enableTime: true, min: "2026-12-17", value: { "@path": "/form/when" } },
    { id: "party", component: "NumberStepper", "@catalogId": DUSK, label: "Party size", min: 1, max: 10, value: { "@path": "/form/party" } },
  ];
  const form = (components: unknown[]) => [
    { version: "1.0", createSurface: { surfaceId: "booking", catalogId: BASIC, dataModel: { form: { party: 2 } } } },
    { version: "1.0", updateComponents: { surfaceId: "booking", components } },
  ];
  const swap = (id: string, change: Record<string, unknown>) =>
    FORM.map((one) => (one.id === id ? Object.fromEntries(Object.entries({ ...one, ...change }).filter(([, value]) => value !== undefined)) : one));

  it("takes the six inputs, each bound to card data", () => {
    const result = parseShowUi(form(FORM));
    expect(result).toEqual({ ok: true, value: { surfaceId: "booking", catalogId: BASIC, components: FORM, dataModel: { form: { party: 2 } } } });
  });

  it("names an input whose value is not bound to card data", () => {
    expect(refusal(form(swap("note", { value: "Window seat" }))))
      .toBe('component "note": value must be a data binding {"@path": "/where/it/goes"}, so what the person enters is kept in card data.');
  });

  it("names NumberStepper as dusk's own component", () => {
    expect(refusal(form(swap("party", { "@catalogId": undefined }))))
      .toBe(`component "party": "NumberStepper" is in dusk's catalog; set catalogId on createSurface, or @catalogId on this component, to ${DUSK}.`);
  });

  it("names an input without a label a screen reader can read", () => {
    expect(refusal(form(swap("budget", { label: undefined }))))
      .toBe('component "budget": a Slider needs a label or an @accessibility label.');
  });

  it("names a DateTimeInput that picks neither a date nor a time", () => {
    expect(refusal(form(swap("when", { enableDate: undefined, enableTime: undefined }))))
      .toBe('component "when": a DateTimeInput needs enableDate, enableTime or both.');
  });

  it("names a range whose max is not above its min", () => {
    expect(refusal(form(swap("budget", { min: 120, max: 20 })))).toBe('component "budget": max must be more than min.');
  });

  it("names a ChoicePicker option value used twice", () => {
    expect(refusal(form(swap("seating", { options: [{ label: "Inside", value: "in" }, { label: "In", value: "in" }] }))))
      .toBe('component "seating": options has the value "in" twice.');
  });

  it("words a tap as the button's label, then each input the person filled by its label, leaving out what is empty or unticked", () => {
    const withButton = [
      { ...FORM[0], children: [...(FORM[0]!.children as string[]), "book"] }, ...FORM.slice(1),
      { id: "book_label", component: "Text", text: "Book table" },
      { id: "book", component: "Button", child: "book_label", action: { event: { name: "book" } } },
    ];
    const parsed = parseShowUi([
      { version: "1.0", createSurface: { surfaceId: "booking", catalogId: BASIC, dataModel: { form: { party: 2, note: "  Window\n seat ", texts: false, seating: ["out"], when: "2026-12-18T19:30" } } } },
      { version: "1.0", updateComponents: { surfaceId: "booking", components: withButton } },
    ]);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(uiCardAction({ v: 1, version: 1, ...parsed.value }, { cardId: "m1", componentId: "book" }, new Date(0))?.text).toBe([
      "Book table",
      "Note for the restaurant: Window\n seat",
      "Seating: Terrace",
      "When: 2026-12-18 19:30",
      "Party size: 2",
    ].join("\n"));
  });
});

describe("parseShowUi with functions", () => {
  const text = (value: unknown, catalogId = BASIC) => [
    { version: "1.0", createSurface: { surfaceId: "s", catalogId, dataModel: { runs: [] } } },
    { version: "1.0", updateComponents: { surfaceId: "s", components: [{ id: "root", component: "Text", text: value }] } },
  ];
  const button = (extra: Record<string, unknown>) => card([
    { id: "root", component: "Button", child: "label", action: { event: { name: "go" } }, ...extra },
    { id: "label", component: "Text", text: "Go" },
  ]);
  const FUNCTIONS = "required, regex, length, numeric, email, formatString, formatNumber, formatCurrency, formatDate, pluralize, openUrl, and, or, not, and from dusk's catalog filter";

  it("names an unknown function, in a field or inside a formatString", () => {
    expect(refusal(text({ "@call": "upper", args: { value: "x" } }))).toBe(`component "root": text unknown function "upper". This card can call ${FUNCTIONS}.`);
    expect(refusal(text({ "@call": "formatString", args: { value: "Hi ${upper(value: ${/name})}" } })))
      .toBe(`component "root": text formatString args.value unknown function "upper". This card can call ${FUNCTIONS}.`);
  });

  it("names a function's missing or unknown argument", () => {
    expect(refusal(text({ "@call": "formatCurrency", args: { value: 3 } }))).toBe('component "root": text formatCurrency needs args.currency.');
    expect(refusal(text({ "@call": "formatNumber", args: { value: 3, places: 2 } }))).toBe('component "root": text formatNumber has no argument "places".');
  });

  it("refuses a regex outside A2UI's dialect or one that could run for a very long time", () => {
    const regex = (pattern: string) => button({ "@checks": [{ condition: { "@call": "regex", args: { value: { "@path": "/code" }, pattern } } }] });
    expect(parseShowUi(regex("^[a-z]+@[a-z]+\\.com$")).ok).toBe(true);
    expect(parseShowUi(regex("^(?=.*\\d).{8,}$")).ok).toBe(true);
    expect(refusal(regex("(a+)+$"))).toBe('component "root": @checks[0].condition regex args.pattern could run for a very long time: it repeats a part that already repeats without limit.');
    expect(refusal(regex("(a|ab)*c"))).toMatch(/could run for a very long time: it repeats a choice/);
    expect(refusal(regex("\\d+\\s*\\d+"))).toMatch(/could run for a very long time: two parts next to each other/);
    expect(refusal(regex("(\\w)\\1"))).toMatch(/A2UI regex dialect does not allow: backreferences/);
  });

  it("takes filter only from dusk's catalog", () => {
    const filter = { "@call": "filter", args: { array: { "@path": "/runs" }, field: "engine", operator: "equals", value: "Claude" } };
    expect(refusal(text(filter))).toBe(`component "root": text "filter" is in dusk's catalog; set catalogId on createSurface, or catalogId on this call, to ${DUSK}.`);
    expect(parseShowUi(text(filter, DUSK)).ok).toBe(true);
    expect(refusal(text({ ...filter, args: { ...filter.args, operator: "sortBy" } }, DUSK))).toBe('component "root": text filter args.operator must be one of equals, notEquals, contains.');
  });

  it("runs openUrl only from a Button's press", () => {
    expect(refusal(text({ "@call": "openUrl", args: { url: "https://example.com" } })))
      .toBe('component "root": text openUrl runs only when the person presses a Button: action {"functionCall": {"@call": "openUrl", ...}}.');
    expect(parseShowUi(button({ action: { functionCall: { "@call": "openUrl", args: { url: "https://example.com/menu" } } } })).ok).toBe(true);
    expect(refusal(button({ action: { functionCall: { "@call": "openUrl", args: { url: "file:///etc/passwd" } } } })))
      .toBe('component "root": action openUrl args.url must be an http:// or https:// address, a data binding or a function call.');
  });

  it("takes @checks on a Button and points checks on an input to the Button", () => {
    expect(parseShowUi(button({ "@checks": [{ condition: { "@call": "required", args: { value: { "@path": "/name" } } }, message: "Enter a name." }] })).ok).toBe(true);
    expect(refusal(card([{ id: "root", component: "CheckBox", label: "Terms", value: { "@path": "/terms" }, "@checks": [{ condition: { "@path": "/terms" } }] }])))
      .toBe('component "root": @checks is only for a Button for now; put the checks on the Button that sends what the person entered.');
  });
});
