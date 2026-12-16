// @vitest-environment happy-dom
import { createElement, useEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppState, Bot, InstanceInfo } from "@/state/store";

const viewer = vi.hoisted(() => ({ opened: 0, closed: 0, status: {} as Record<string, unknown> }));
vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useCaptionChrome: () => ({ padClass: undefined }),
  useDesktopCapabilities: () => ({
    ready: true,
    capabilities: {
      host: { platform: "darwin", label: "Host", session: "unknown", packaged: true, homeDir: "/Users/me" },
      windowChrome: "native",
      screenPreview: { available: false, interaction: "none" },
      dictation: { available: false, engine: "none", onDevice: false },
      localComputer: { available: false, support: "unsupported", enabled: false, status: "unavailable" },
    },
  }),
}));
vi.mock("./BrowserPanel", () => ({ BrowserPanel: () => null }));
vi.mock("./LiveDesktop", () => ({
  LiveDesktop: ({ onReadyChange }: { onReadyChange: (ready: boolean) => void }) => {
    useEffect(() => { viewer.opened++; onReadyChange(true); return () => { viewer.closed++; }; }, []);
    return createElement("div", { "data-watching": "" });
  },
}));
vi.mock("./bot-settings/RoutinesSection", () => ({ RoutinesSection: () => null }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  api: async (path: string) => {
    if (path.startsWith("/api/bots/bot/computer/control")) return { held: false, helpReason: null };
    if (path.startsWith("/api/bots/bot/computer?")) return viewer.status;
    return {};
  },
}));

const { ComputerPanel } = await import("./ComputerPanel");
const { BotEditorStore, initialState } = await import("@/state/store");
const { publishLiveFrame } = await import("@/lib/live-events");

const RESOURCE = "computer:vps:box:bot";
const READY = { configured: true, ready: true, managed: true, imageMatches: true, container: "running", resourceKey: RESOURCE };
const bot = {
  id: "bot", threadId: "thread", name: "Fixture", title: "", description: "", color: "green",
  notifications: true, unread: false, busy: true, computer: "cloud", messages: [],
  modelSelection: { instanceId: "claude", model: "m" },
  tasks: [{ threadId: "thread", title: "Thread", createdAt: 1, approvalMode: "ask" }],
} as unknown as Bot;
const engine = {
  instanceId: "claude", driverKind: "claudeAgent", displayName: "Claude", access: "subscription",
  snapshot: { state: "available", version: "1", authenticated: true },
  models: { default: "m", options: [{ id: "m", label: "M" }] },
  capabilities: { computerMcp: true, browserMcp: true },
} as InstanceInfo;

let root: Root;
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((resolve) => setImmediate(resolve));
  }
};
const botUsedItsComputer = () => flushSync(() => publishLiveFrame({ kind: "computer-state", botId: "bot", resourceKey: RESOURCE, state: "ready" }));

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  viewer.status = READY;
  const state: AppState = { ...initialState, bots: [bot], selectedId: bot.id, instances: [engine], config: { vps: { configured: true } } as AppState["config"] };
  const value = { state, dispatch: vi.fn(), flushBotPatches: async () => null, refreshInstances: async () => {}, refreshModels: async () => {} };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  flushSync(() => root.render(createElement(BotEditorStore, { value, children: createElement(ComputerPanel, { bot, inline: true }) })));
  await settle();
});
afterAll(() => {
  root.unmount();
  vi.useRealTimers();
});

describe("watching the bot's screen while it works", () => {
  it("keeps the live view open when a check after the bot's action finds the desktop slow to answer", async () => {
    expect(document.querySelector("[data-watching]")).not.toBeNull();
    const opened = viewer.opened;

    viewer.status = { ...READY, ready: false, desktopReady: false, desktop_error: "cua-driver health check timed out" };
    botUsedItsComputer();
    await settle();
    viewer.status = READY;
    await vi.advanceTimersByTimeAsync(3_000);
    await settle();

    expect(document.querySelector("[data-watching]")).not.toBeNull();
    expect({ opened: viewer.opened - opened, closed: viewer.closed }).toEqual({ opened: 0, closed: 0 });
  });
});
