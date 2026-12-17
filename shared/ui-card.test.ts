import { describe, expect, it } from "vitest";

import { parseShowUi } from "./ui-card.ts";

const BASIC = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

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
    expect(refusal(card([{ id: "root", component: "Spinner" }]))).toBe('component "root": unknown component "Spinner". This card can use Text, Row, Column, Card and Button.');
  });

  it("names a basic catalog component this card cannot use yet", () => {
    expect(refusal(card([{ id: "root", component: "Slider", value: 3 }]))).toBe('component "root": "Slider" is not in the UI catalog yet. This card can use Text, Row, Column, Card and Button.');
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
