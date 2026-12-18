import {
  BOOKED, BOOKING_AT_EIGHT, BOOKING_FORM, BOOKING_PICKED, BOOKING_SENT, FROM_THE_RESTAURANT, MENU_BY_EMAIL, PLACE, PLACE_DATA, PREFERENCES,
  RUNS_BY_ENGINE, RUNS_THIS_WEEK, uiCardRow,
} from "../../../scripts/testing/chat-gallery/ui-card-samples.ts";
import { UI_DUSK_CATALOG } from "../../../shared/ui-card-functions.ts";

const card = (...args: Parameters<typeof uiCardRow>) => ({ kind: "ui", ...uiCardRow(...args) });
const dusk = { catalogId: UI_DUSK_CATALOG };

export const CARD_BOTS = [
  {
    name: "Nova", color: "purple", body: "kit", chief: true, pinned: true,
    chat: [
      ["me", "Can you book us a table at Osteria Lume on Friday? Two of us, around half seven.", 30],
      ["Nova", "19:30 was gone, so I moved it to 20:00. Tap Book table if that works.", 29],
      ["Nova", "", 29, card(BOOKING_AT_EIGHT, { version: 2 })],
      ["me", "Book table", 20],
      ["Nova", "Booked. Osteria Lume has you down for Friday at 20:00.", 19],
      ["Nova", "", 19, card(BOOKING_AT_EIGHT.map((one) => (one.id === "title" ? { ...one, text: "#### Booked: table for 2 at Osteria Lume" } : one)), { version: 3, done: true })],
      ["me", "Send me the menu as a file.", 6],
      ["Nova", "Here it is, with the wine list at the end.", 5, {
        attachments: [{ kind: "file", path: "notes/osteria-lume-menu.md", mime: "text/markdown", name: "osteria-lume-menu.md" }],
        reactions: [{ emoji: "❤️", by: "user", at: 1 }],
      }],
    ],
  },
  {
    name: "Pip", color: "blue", body: "pip", pinned: true,
    chat: [
      ["me", "Can you book us a table at Osteria Lume on Friday? Two of us, around half seven.", 40],
      ["Pip", "Sure. I picked 19:30, change anything you like and tap Book table.", 39],
      ["Pip", "", 39, card(BOOKING_FORM, { version: 1 }, { ...dusk, dataModel: BOOKING_PICKED })],
      ["me", "Also remember how we like to eat out.", 30],
      ["Pip", "Tell me here and I will keep it for next time.", 29],
      ["Pip", "", 29, card(PREFERENCES, { version: 1 }, { dataModel: { likes: { seating: ["out"], budget: 45, extras: ["cake"], course: ["soup"] } } })],
      ["Pip", "Booked. Osteria Lume has you down for Friday at 19:30.", 10],
      ["Pip", "", 10, card(BOOKED, { version: 2, done: true }, { ...dusk, dataModel: BOOKING_SENT })],
    ],
  },
  {
    name: "Echo", color: "pink", body: "mochi", pinned: true,
    chat: [
      ["me", "Tell me about Osteria Lume before I book.", 50],
      ["Echo", "Here it is. The menu is in its own tab, and you can flip through the rooms.", 49],
      ["Echo", "", 49, card(PLACE, { version: 1 }, { ...dusk, dataModel: PLACE_DATA })],
      ["me", "Did everyone confirm for Friday?", 20],
      ["Echo", "Three of four so far. The restaurant also sent a voice note and a short room tour.", 19],
      ["Echo", "", 19, card(FROM_THE_RESTAURANT, { version: 1 }, dusk)],
    ],
  },
  {
    name: "Quill", color: "orange", body: "loaf", pinned: true,
    chat: [
      ["me", "How much have my bots used this month?", 60],
      ["Quill", "Here is the week so far and where you stand on the monthly limit. Tap an engine to narrow it down.", 59],
      ["Quill", "", 59, card(RUNS_BY_ENGINE, { version: 1 }, { ...dusk, dataModel: RUNS_THIS_WEEK })],
      ["me", "Can Osteria Lume send me their menu?", 20],
      ["Quill", "They can email it. Put in your address and tap Send the menu.", 19],
      ["Quill", "", 19, card(MENU_BY_EMAIL, { version: 1 }, { dataModel: { email: "ana@example" } })],
    ],
  },
];

const LAST_MADE = {
  name: "Tally", color: "yellow", body: "cheep",
  chat: [["me", "how much did we spend on food this month?", 90], ["Tally", "$612 so far, about $90 under last month.", 89]],
};

export const TEAM = [...CARD_BOTS, LAST_MADE];

export const ROOM = {
  name: "Dinner plans",
  members: ["Nova", "Pip"],
  chat: [["me", "who is coming on Friday?", 22], ["Nova", "Pip and I have it covered.", 21]],
};

export const ROUTINES: Array<{ name: string; prompt: string; bot: string; schedule: unknown }> = [];
