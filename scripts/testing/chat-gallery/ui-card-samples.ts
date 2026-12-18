import { parseShowUi, uiCardFallbackText, type UiCardPayload } from "../../../shared/ui-card.ts";
import { UI_BASIC_CATALOG } from "../../../shared/ui-card-functions.ts";

export function uiCardRow(components: unknown[], state: Pick<UiCardPayload, "version" | "done" | "deleted">, surface: Record<string, unknown> = {}) {
  const parsed = parseShowUi([
    { version: "1.0", createSurface: { surfaceId: "booking", catalogId: UI_BASIC_CATALOG, ...surface } },
    { version: "1.0", updateComponents: { surfaceId: "booking", components } },
  ]);
  if (!parsed.ok) throw new Error(parsed.error);
  return { text: state.deleted ? "" : uiCardFallbackText(parsed.value), ui: { v: 1 as const, ...parsed.value, ...state, ...(state.deleted ? { components: [] } : {}) } };
}

const BOOKING_CARD = [
  { id: "root", component: "Card", child: "body" },
  { id: "body", component: "Column", children: ["title", "where", "slot", "actions"] },
  { id: "title", component: "Text", text: "#### Table for 2 at Osteria Lume" },
  { id: "where", component: "Text", text: "14 Calle Nueva. Tables free Friday from 18:00 to 21:30.", variant: "caption" },
  { id: "slot", component: "Card", child: "slot_text" },
  { id: "slot_text", component: "Column", children: ["when", "party"] },
  { id: "when", component: "Text", text: "Friday 18 December at 19:30" },
  { id: "party", component: "Text", text: "Party of 2, window table if free", variant: "caption" },
  { id: "actions", component: "Row", justify: "end", children: ["skip", "book"] },
  { id: "skip_label", component: "Text", text: "Not now" },
  { id: "skip", component: "Button", child: "skip_label", variant: "borderless", action: { event: { name: "skip" } } },
  { id: "book_label", component: "Text", text: "Book table" },
  { id: "book", component: "Button", child: "book_label", variant: "primary", action: { event: { name: "book_table" } } },
];

export const BOOKING_AT_EIGHT = BOOKING_CARD.map((one) => (one.id === "when" ? { ...one, text: "Friday 18 December at 20:00" } : one));

export const BOOKING_FORM = [
  { id: "root", component: "Card", child: "body" },
  { id: "body", component: "Column", children: ["head", "slot", "party", "note", "texts", "actions"] },
  { id: "head", component: "Row", align: "start", children: ["head_text", "holds"] },
  { id: "head_text", component: "Column", children: ["title", "where"], weight: 1 },
  { id: "title", component: "Text", text: "#### Table for 2 at Osteria Lume" },
  { id: "where", component: "Text", text: "14 Calle Nueva. Tables free Friday from 18:00 to 21:30.", variant: "caption" },
  { id: "holds", component: "Text", text: "Holds 10 min", variant: "caption" },
  { id: "slot", component: "Row", children: ["date", "time"] },
  { id: "date", component: "DateTimeInput", label: "Date", enableDate: true, min: "2026-12-17", value: { "@path": "/booking/date" }, weight: 1 },
  { id: "time", component: "DateTimeInput", label: "Time", enableTime: true, min: "18:00", max: "21:30", value: { "@path": "/booking/time" }, weight: 1 },
  { id: "party", component: "NumberStepper", label: "Party size", min: 1, max: 10, value: { "@path": "/booking/party" } },
  { id: "note", component: "TextField", label: "Note for the restaurant", placeholder: "Allergies, a birthday, a high chair", variant: "longText", value: { "@path": "/booking/note" } },
  { id: "texts", component: "CheckBox", label: "Text me if an earlier table opens", value: { "@path": "/booking/texts" } },
  { id: "actions", component: "Row", justify: "end", children: ["skip", "book"] },
  { id: "skip_label", component: "Text", text: "Not now" },
  { id: "skip", component: "Button", child: "skip_label", variant: "borderless", action: { event: { name: "skip" } } },
  { id: "book_label", component: "Text", text: "Book table" },
  { id: "book", component: "Button", child: "book_label", variant: "primary", action: { event: { name: "book_table" } } },
];

export const BOOKING_PICKED = { booking: { date: "2026-12-18", time: "19:30", party: 2 } };

export const BOOKING_SENT = { booking: { ...BOOKING_PICKED.booking, note: "Window seat if possible. One of us is vegetarian.", texts: true } };

const replaced = (list: Array<{ id: string }>, gone: string[], changes: Array<{ id: string }>) =>
  [...list.filter((one) => !gone.includes(one.id) && !changes.some((change) => change.id === one.id)), ...changes];

export const BOOKED = replaced(BOOKING_FORM, ["holds", "skip", "skip_label"], [
  { id: "head", component: "Row", align: "start", children: ["head_text", "booked"] },
  { id: "head_text", component: "Column", children: ["confirmation", "title", "where"], weight: 1 },
  { id: "confirmation", component: "Text", text: "Confirmation LUME-4821", variant: "caption" },
  { id: "booked", component: "Badge", text: "Booked", color: "success" },
  { id: "actions", component: "Row", justify: "end", children: ["change", "book"] },
  { id: "change_label", component: "Text", text: "Change" },
  { id: "change", component: "Button", child: "change_label", variant: "borderless", action: { event: { name: "change" } } },
  { id: "book_label", component: "Text", text: "Booked" },
]);

export const PREFERENCES = [
  { id: "root", component: "Card", child: "body" },
  { id: "body", component: "Column", children: ["title", "seating", "budget", "extras", "course", "send"] },
  { id: "title", component: "Text", text: "#### How you like to eat out" },
  { id: "seating", component: "ChoicePicker", label: "Seating", displayStyle: "chips", options: [{ label: "Inside", value: "in" }, { label: "Terrace", value: "out" }, { label: "Bar", value: "bar" }], value: { "@path": "/likes/seating" } },
  { id: "budget", component: "Slider", label: "Budget per person, in euro", min: 20, max: 120, steps: 20, value: { "@path": "/likes/budget" } },
  { id: "extras", component: "ChoicePicker", label: "Extras", variant: "multipleSelection", options: [{ label: "High chair", value: "chair" }, { label: "Birthday cake", value: "cake" }], value: { "@path": "/likes/extras" } },
  { id: "course", component: "ChoicePicker", label: "Usual first course", options: [{ label: "Antipasti", value: "antipasti" }, { label: "Soup", value: "soup" }, { label: "Salad", value: "salad" }], value: { "@path": "/likes/course" } },
  { id: "send_label", component: "Text", text: "Save" },
  { id: "send", component: "Button", child: "send_label", variant: "primary", action: { event: { name: "save" } } },
];

export const RUNS_BY_ENGINE = [
  { id: "root", component: "Card", child: "body" },
  { id: "body", component: "Column", children: ["head", "engine", "per_day", "runs", "split", "limit_row", "limit_bar"] },
  { id: "head", component: "Row", align: "start", children: ["head_text", "sample", "updated"] },
  { id: "head_text", component: "Column", children: ["title", "about"], weight: 1 },
  { id: "title", component: "Text", text: "#### Usage this month" },
  { id: "about", component: "Text", variant: "caption", text: "Made-up sample runs. All engines share one limit." },
  { id: "sample", component: "Badge", text: "Sample data", color: "info", size: "sm" },
  { id: "updated", component: "Text", variant: "caption", text: "Updated 09:40" },
  { id: "engine", component: "ChoicePicker", label: "Engine", variant: "multipleSelection", displayStyle: "chips",
    options: [{ label: "Claude", value: "Claude" }, { label: "Codex", value: "Codex" }, { label: "Pi", value: "Pi" }], value: { "@path": "/engine" } },
  { id: "per_day", component: "Chart", type: "bar", title: "Cost per day, Dec 11 to 14", data: { "@path": "/days" }, xField: "day",
    series: [{ field: "Claude", label: "Claude" }, { field: "Codex", label: "Codex" }, { field: "Pi", label: "Pi" }] },
  { id: "runs", component: "Table", "@accessibility": { label: "Runs this week" },
    columns: [{ header: "Day", field: "day" }, { header: "Engine", field: "engine" }, { header: "Task", field: "task" }, { header: "Tokens", field: "tokens", align: "end" }, { header: "Cost", field: "cost", align: "end" }],
    rows: { "@call": "filter", args: { array: { "@path": "/runs" }, field: "engine", operator: "equals", value: { "@path": "/engine" } } } },
  { id: "split", component: "Divider" },
  { id: "limit_row", component: "Row", justify: "spaceBetween", children: ["limit_name", "limit"] },
  { id: "limit_name", component: "Text", text: "Monthly limit" },
  { id: "limit", component: "Text", variant: "caption", text: { "@call": "formatString", args: {
    value: "${formatCurrency(value: ${/used}, currency: 'USD')} of ${formatCurrency(value: ${/limit}, currency: 'USD', decimals: 0)}",
  } } },
  { id: "limit_bar", component: "Progress", value: 0.62, label: "Resets Jan 1" },
];

export const RUNS_THIS_WEEK = {
  used: 186.4, limit: 300, engine: [],
  days: [
    { day: "Dec 11", Claude: 2.1, Codex: 0, Pi: 0.18 },
    { day: "Dec 12", Claude: 7.4, Codex: 3.2, Pi: 0 },
    { day: "Dec 13", Claude: 0, Codex: 4.15, Pi: 0 },
    { day: "Dec 14", Claude: 5.59, Codex: 0, Pi: 0.05 },
  ],
  runs: [
    { day: "Dec 11", engine: "Claude", task: "Inbox digest", tokens: "182k", cost: "$2.10" },
    { day: "Dec 11", engine: "Pi", task: "Price watch: headphones", tokens: "40k", cost: "$0.18" },
    { day: "Dec 12", engine: "Claude", task: "Refactor billing module", tokens: "640k", cost: "$7.40" },
    { day: "Dec 12", engine: "Codex", task: "Fix flaky test suite", tokens: "410k", cost: "$3.20" },
    { day: "Dec 13", engine: "Codex", task: "Move config to env", tokens: "520k", cost: "$4.15" },
    { day: "Dec 14", engine: "Claude", task: "Weekly report", tokens: "210k", cost: "$5.59" },
    { day: "Dec 14", engine: "Pi", task: "Garden watering reminder", tokens: "12k", cost: "$0.05" },
  ],
};

export const PLACE = [
  { id: "root", component: "Card", child: "body" },
  { id: "body", component: "Column", children: ["photo", "head", "facts", "split", "tabs", "rooms", "actions"] },
  { id: "photo", component: "Image", url: "https://images.example.com/osteria-lume/dining-room.jpg", description: "The dining room at Osteria Lume", variant: "header" },
  { id: "head", component: "Row", align: "start", children: ["head_text", "rating"] },
  { id: "head_text", component: "Column", children: ["title", "where"], weight: 1 },
  { id: "title", component: "Text", text: "#### Osteria Lume" },
  { id: "where", component: "Text", text: "Wood-fired Italian, 14 Calle Nueva", variant: "caption" },
  { id: "rating", component: "Badge", text: "4.6 stars", color: "success" },
  { id: "facts", component: "List", children: ["fact_open", "fact_phone"] },
  { id: "fact_open", component: "Row", align: "center", children: ["open_icon", "open_text"] },
  { id: "open_icon", component: "Icon", name: "clock" },
  { id: "open_text", component: "Text", text: "Open 18:00 to 23:00, closed Mondays" },
  { id: "fact_phone", component: "Row", align: "center", children: ["phone_icon", "phone_text"] },
  { id: "phone_icon", component: "Icon", name: "phone" },
  { id: "phone_text", component: "Text", text: "+34 912 555 014" },
  { id: "split", component: "Divider" },
  { id: "tabs", component: "Tabs", tabs: [{ title: "Before you go", child: "before" }, { title: "Menu", child: "menu" }] },
  { id: "before", component: "Markdown", text: "The table is held for **15 minutes**.\n\n- Deposit: 10 euro, refunded at the table\n- Booking reference `LUME-4821`" },
  { id: "menu", component: "List", children: { componentId: "dish", path: "/menu" } },
  { id: "dish", component: "Text", text: { "@path": "name" } },
  { id: "rooms", component: "Carousel", "@accessibility": { label: "Rooms" }, children: { componentId: "room", path: "/rooms" } },
  { id: "room", component: "Card", child: "room_text" },
  { id: "room_text", component: "Column", children: ["room_name", "room_seats"] },
  { id: "room_name", component: "Text", text: { "@path": "name" } },
  { id: "room_seats", component: "Text", text: { "@path": "seats" }, variant: "caption" },
  { id: "actions", component: "Row", justify: "end", children: ["cancel", "book"] },
  { id: "cancel", component: "Modal", trigger: "cancel_open", content: "cancel_sheet" },
  { id: "cancel_open_label", component: "Text", text: "Cancel booking" },
  { id: "cancel_open", component: "Button", child: "cancel_open_label", variant: "borderless", action: { event: { name: "cancel_open" } } },
  { id: "cancel_sheet", component: "Column", children: ["cancel_why", "cancel_it"] },
  { id: "cancel_why", component: "Text", text: "You get the 10 euro deposit back." },
  { id: "cancel_it_label", component: "Text", text: "Cancel it" },
  { id: "cancel_it", component: "Button", child: "cancel_it_label", action: { event: { name: "cancel_booking" } } },
  { id: "book_label", component: "Text", text: "Book table" },
  { id: "book", component: "Button", child: "book_label", variant: "primary", action: { event: { name: "book_table" } } },
];

export const PLACE_DATA = {
  menu: [{ name: "Burrata, blood orange" }, { name: "Tagliatelle al ragù" }, { name: "Wood-oven sea bass" }],
  rooms: [{ name: "Window room", seats: "Tables for 2 and 4" }, { name: "Main room", seats: "Up to 10 at one table" }, { name: "Terrace", seats: "Heated, tables for 2" }],
};

export const FROM_THE_RESTAURANT = [
  { id: "root", component: "Card", child: "body" },
  { id: "body", component: "Column", children: ["title", "status", "guests", "voice", "tour", "request"] },
  { id: "title", component: "Text", text: "#### Friday at Osteria Lume" },
  { id: "status", component: "Row", children: ["paid", "waiting", "live"] },
  { id: "paid", component: "Badge", text: "Deposit paid", color: "success" },
  { id: "waiting", component: "Badge", text: "Table not set", color: "warning", variant: "outline" },
  { id: "live", component: "Badge", text: "Live", color: "info", variant: "dot" },
  { id: "guests", component: "Progress", value: 0.75, label: "3 of 4 guests confirmed" },
  { id: "voice", component: "AudioPlayer", url: "https://media.example.com/osteria-lume/voice-note.m4a", description: "Voice note from Osteria Lume" },
  { id: "tour", component: "Video", url: "https://media.example.com/osteria-lume/room-tour.mp4" },
  { id: "request", component: "CodeBlock", language: "bash", code: "curl -X POST https://api.example.com/v1/bookings \\\n  -d '{\"party\": 2, \"time\": \"2026-12-18T19:30\"}'" },
];

export const MENU_BY_EMAIL = [
  { id: "root", component: "Card", child: "body" },
  { id: "body", component: "Column", children: ["title", "email", "actions"] },
  { id: "title", component: "Text", text: "#### Get the Osteria Lume menu" },
  { id: "email", component: "TextField", label: "Email", placeholder: "you@example.com", value: { "@path": "/email" } },
  { id: "actions", component: "Row", justify: "end", children: ["send"] },
  { id: "send_label", component: "Text", text: "Send the menu" },
  { id: "send", component: "Button", child: "send_label", variant: "primary", action: { event: { name: "send_menu" } }, "@checks": [
    { condition: { "@call": "required", args: { value: { "@path": "/email" } } }, message: "Enter the email to send it to." },
    { condition: { "@call": "email", args: { value: { "@path": "/email" } } }, message: "That email does not look complete. Check the part after the @." },
  ] },
];
