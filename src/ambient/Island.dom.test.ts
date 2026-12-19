// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { GRACE, HOVER_OUT_MS, Island } from "./Island";
import type { AmbientAct, AmbientBot, AmbientBridge, AmbientSnapshot } from "./types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const bot = (id: string, fields: Partial<AmbientBot>): AmbientBot => ({
  id, threadId: `t-${id}`, name: id, color: "blue", look: null, face: null, avatar: null, status: "idle", detail: "", line: "", at: 1, unread: false, asks: 0,
  approval: null, waits: null, question: null, ...fields,
});

it("puts the asking bots first, answers each ask below the mascots for that bot only, and says how many more wait", async () => {
  let feed: (snapshot: AmbientSnapshot) => void = () => {};
  const acts: AmbientAct[] = [];
  const bridge: AmbientBridge = {
    surface: "island", onState: (cb) => { feed = cb; return () => {}; }, onLayout: () => () => {}, pointer() {}, open() {}, act: (next) => acts.push(next), order() {}, ready() {},
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(createElement(Island, { bridge })));
  await act(async () => feed({
    lang: "en",
    labels: { island: "Your bots", more: "{count} more waiting", allow: "Allow", deny: "Deny" },
    bots: [
      bot("Echo", { status: "needs-you", waits: "approval", asks: 1, detail: "Wants to run a command", approval: { requestId: "r1", threadId: "t-Echo", title: "npm test" } }),
      bot("Scout", { status: "working" }),
      bot("Nova", { status: "needs-you", waits: "question", asks: 1, question: { requestId: "q1", threadId: "t-Nova", title: "Which branch?", choices: ["main", "dev"] } }),
    ],
  }));
  // the compact island shows a change once it has held for a moment
  await act(async () => new Promise((resolve) => setTimeout(resolve, 650)));
  expect([...host.querySelectorAll(".amb-strip [data-row]")].map((cell) => cell.getAttribute("data-row"))).toEqual(["Nova", "Echo", "Scout"]);
  expect(host.querySelector(".amb-more")?.textContent).toBe("+1");
  expect(host.querySelector(".amb-island-hit")?.getAttribute("aria-label")).toBe("Your bots, 1 more waiting");
  // one ask per bot that waits, none for the one at work
  const asks = [...host.querySelectorAll<HTMLElement>(".amb-ask")];
  expect(asks.map((ask) => ask.getAttribute("data-ask"))).toEqual(["Nova", "Echo"]);
  expect(asks[0]!.querySelector(".amb-ask-line")?.textContent).toBe("NovaWhich branch?");
  await act(async () => [...asks[0]!.querySelectorAll<HTMLButtonElement>(".amb-choices button")].find((choice) => choice.textContent === "dev")!.click());
  await act(async () => [...asks[1]!.querySelectorAll<HTMLButtonElement>(".amb-choices button")].find((choice) => choice.textContent === "Allow")!.click());
  expect(acts).toEqual([
    { kind: "answer", botId: "Nova", threadId: "t-Nova", requestId: "q1", text: "dev" },
    { kind: "allow", botId: "Echo", threadId: "t-Echo", requestId: "r1" },
  ]);
  expect(host.querySelector('.amb-ask[data-ask="Scout"]')).toBeNull();
  await act(async () => root.unmount());
});

it("opens into a grid of mascots with their names, no tip under the one pointed at, and a click opens that bot", async () => {
  let feed: (snapshot: AmbientSnapshot) => void = () => {};
  const opened: string[] = [];
  const bridge: AmbientBridge = {
    surface: "island", onState: (cb) => { feed = cb; return () => {}; }, onLayout: () => () => {}, pointer() {}, open: (botId) => opened.push(botId), act() {}, order() {}, ready() {},
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(createElement(Island, { bridge, forceOpen: true })));
  const team = Array.from({ length: 14 }, (_, index) => bot(`Bot${index}`, { line: `said ${index}`, at: Date.now() - 3_600_000, chat: [{ id: "m1", from: "bot", text: "hello", at: 1 }] }));
  await act(async () => feed({ lang: "en", labels: { open: "Open {name}" }, bots: team }));
  const strip = host.querySelector(".amb-strip")!;
  // every bot in the one grid, however many (it wraps onto more rows: ambient-css.test.ts)
  expect(strip.querySelectorAll(".amb-strip-bot")).toHaveLength(14);
  expect(host.querySelectorAll(".amb-strip")).toHaveLength(1);
  // each cell: the mascot and its name, the line only on hover, no chat
  expect(strip.querySelector('[data-row="Bot3"] .amb-strip-name')?.textContent).toBe("Bot3");
  expect(host.querySelector(".amb-panel")!.textContent).not.toContain("said");
  expect(host.querySelector(".amb-row, .amb-chat")).toBeNull();
  const mascot = strip.querySelector<HTMLButtonElement>('[data-row="Bot3"] .amb-strip-bot')!;
  expect(mascot.getAttribute("aria-label")).toBe("Open Bot3. 1h");
  // pointing at a mascot shows no tip: in the grid it would cover the next row or run past the panel's edge
  await act(async () => mascot.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
  expect(host.querySelector(".amb-tip")).toBeNull();
  expect(host.querySelector(".amb-panel")!.textContent).not.toContain("said");
  await act(async () => mascot.click());
  expect(opened).toEqual(["Bot3"]);
  // the notch is never outlined while it is open: its hit target is gone
  expect(host.querySelector(".amb-island-hit")).toBeNull();
  await act(async () => root.unmount());
});

it("closes in a balanced beat: a pointer in the margin or back within HOVER_OUT_MS keeps it open, then it folds", async () => {
  let feed: (snapshot: AmbientSnapshot) => void = () => {};
  const bridge: AmbientBridge = {
    surface: "island", onState: (cb) => { feed = cb; return () => {}; }, onLayout: () => () => {}, pointer() {}, open() {}, act() {}, order() {}, ready() {},
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(createElement(Island, { bridge })));
  await act(async () => feed({ lang: "en", labels: {}, bots: [bot("Nova", { status: "working" })] }));
  const stage = host.querySelector(".amb-stage")!;
  const move = (x: number, y: number) => act(async () => { document.dispatchEvent(new MouseEvent("mousemove", { clientX: x, clientY: y })); });
  const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
  // the island sits at the top middle of its 560 wide stage; the open panel is 432 wide
  await move(280, 12);
  expect(stage.hasAttribute("data-open")).toBe(true);
  await wait(300);
  // just past the panel's side, inside the margin: still on it
  await move(280 + 432 / 2 + GRACE, 40);
  await wait(HOVER_OUT_MS + 100);
  expect(stage.hasAttribute("data-open")).toBe(true);
  // past the margin, and back in time: nothing happened
  await move(280 + 432 / 2 + GRACE + 8, 40);
  await wait(HOVER_OUT_MS / 3);
  await move(280, 40);
  await wait(HOVER_OUT_MS + 100);
  expect(stage.hasAttribute("data-open")).toBe(true);
  // away for good: a short grace, then folded
  await move(10, 490);
  await wait(HOVER_OUT_MS / 3);
  expect(stage.hasAttribute("data-open")).toBe(true);
  await wait(HOVER_OUT_MS);
  expect(stage.hasAttribute("data-open")).toBe(false);
  await act(async () => root.unmount());
});
it("marks each mascot's state as the dock does: blue working, green unseen reply, a numbered bubble for asks", async () => {
  let feed: (snapshot: AmbientSnapshot) => void = () => {};
  const bridge: AmbientBridge = {
    surface: "island", onState: (cb) => { feed = cb; return () => {}; }, onLayout: () => () => {}, pointer() {}, open() {}, act() {}, order() {}, ready() {},
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(createElement(Island, { bridge, forceOpen: true })));
  const minutes = (count: number) => Date.now() - count * 60_000;
  await act(async () => feed({ lang: "en", labels: { working: "Working", "needs-you": "Needs you", waiting: "Waiting", done: "Replied", error: "Failed", now: "now", open: "Open {name}" }, bots: [
    bot("Ada", { at: minutes(120) }),
    bot("Bolt", { status: "working", detail: "Deploying" }),
    bot("Rivet", { status: "done", unread: true, line: "Fixed.", at: minutes(5) }),
    bot("Cinder", { status: "error", unread: true, line: "Build failed." }),
    bot("Atlas", { status: "needs-you", waits: "approval", asks: 2 }),
  ] }));
  const cells = [...host.querySelectorAll(".amb-strip [data-row]")];
  const marks = cells.map((cell) => [cell.getAttribute("data-row"), cell.querySelector(".amb-state-dot")?.getAttribute("data-state") ?? null, cell.querySelector(".amb-bubble")?.textContent ?? null]);
  expect(marks).toEqual([["Atlas", null, "2"], ["Cinder", null, "!"], ["Bolt", "working", null], ["Rivet", "done", null], ["Ada", null, null]]);
  // under each mascot its name and its state in one short word that fits the 48px cell; resting, only when it was last active
  expect(cells.map((cell) => cell.querySelector(".amb-strip-state")?.textContent)).toEqual(["Waiting", "Failed", "Working", "Replied", "2h"]);
  // the full state is in each mascot's name for a screen reader, not only its colour
  expect(cells[2]!.querySelector("button")?.getAttribute("aria-label")).toBe("Open Bolt. Working");
  expect(cells[0]!.querySelector("button")?.getAttribute("aria-label")).toBe("Open Atlas. Needs you");
  expect(cells[3]!.querySelector("button")?.getAttribute("aria-label")).toBe("Open Rivet. Replied 5m");
  await act(async () => root.unmount());
});

it("shows nothing with no bots: no notch face, no panel, no placeholder", async () => {
  let feed: (snapshot: AmbientSnapshot) => void = () => {};
  const bridge: AmbientBridge = {
    surface: "island", onState: (cb) => { feed = cb; return () => {}; }, onLayout: () => () => {}, pointer() {}, open() {}, act() {}, order() {}, ready() {},
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(createElement(Island, { bridge, forceOpen: true })));
  await act(async () => feed({ lang: "en", labels: {}, bots: [] }));
  expect(host.querySelector(".amb-stage")?.hasAttribute("data-empty")).toBe(true);
  expect(host.querySelector(".amb-compact-tile")).toBeNull();
  expect(host.querySelector(".amb-strip-bot")).toBeNull();
  await act(async () => root.unmount());
});

it("wakes for a sign-in too, with an Open button since it is settled in the app", async () => {
  let feed: (snapshot: AmbientSnapshot) => void = () => {};
  const bridge: AmbientBridge = {
    surface: "island", onState: (cb) => { feed = cb; return () => {}; }, onLayout: () => () => {}, pointer() {}, open() {}, act() {}, order() {}, ready() {},
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(createElement(Island, { bridge })));
  await act(async () => feed({ lang: "en", labels: { waiting: "Waiting", "needs-you": "Needs you", openShort: "Open", wakeSignIn: "Needs you to sign in" }, bots: [
    bot("Cinder", { status: "needs-you", waits: "sign-in", asks: 1, detail: "Sign in to pastebin.com" }),
  ] }));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 650)));
  const glyph = host.querySelector(".amb-emoji-glyph");
  expect(glyph?.textContent).toBe("🔑");
  expect(glyph?.getAttribute("aria-label")).toBe("Needs you to sign in");
  expect(host.querySelector('.amb-ask[data-ask="Cinder"] .amb-choices button')?.textContent).toBe("Open");
  await act(async () => root.unmount());
});

it("stays a bare notch while bots work or send quick replies, and wakes with a fitting emoji for what needs the person", async () => {
  let feed: (snapshot: AmbientSnapshot) => void = () => {};
  const bridge: AmbientBridge = {
    surface: "island", onState: (cb) => { feed = cb; return () => {}; }, onLayout: () => () => {}, pointer() {}, open() {}, act() {}, order() {}, ready() {},
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(createElement(Island, { bridge })));
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 700)));
  const emoji = () => host.querySelector(".amb-emoji-glyph")?.textContent ?? null;
  await act(async () => feed({ lang: "en", labels: {}, bots: [bot("Nova", { status: "working" }), bot("Rivet", { status: "talking" })] }));
  await settle();
  expect([emoji(), host.querySelector(".amb-compact-tile")]).toEqual([null, null]);
  await act(async () => feed({ lang: "en", labels: {}, bots: [bot("Nova", { status: "done", unread: true, at: 5, ran: 20_000 }), bot("Rivet", { status: "talking" })] }));
  await settle();
  expect(emoji()).toBeNull();
  await act(async () => feed({ lang: "en", labels: {}, bots: [bot("Nova", { status: "done", unread: true, at: 5, ran: 20_000 }), bot("Rivet", { status: "done", unread: true, at: 6, ran: 300_000 })] }));
  await settle();
  expect(emoji()).toBe("🎉");
  expect(host.querySelector(".amb-compact-mark")?.getAttribute("data-moment")).toBe("celebrate");
  await act(async () => root.unmount());
});
