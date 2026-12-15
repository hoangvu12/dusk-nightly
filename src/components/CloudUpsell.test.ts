import { createElement, type EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { EMPTY_ONBOARDING } from "@/lib/onboarding";
import { dayKey, NUDGE_KEY } from "@/lib/cloud-nudge";

const f = vi.hoisted(() => ({ values: [] as unknown[], index: 0, effects: [] as EffectCallback[], refs: [] as { current: unknown }[], ref: 0, state: {} as any, dispatch: null as any }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useState: (initial: unknown) => { const index = f.index++; if (!(index in f.values)) f.values[index] = typeof initial === "function" ? initial() : initial;
    return [f.values[index], (next: unknown) => { f.values[index] = typeof next === "function" ? (next as (value: unknown) => unknown)(f.values[index]) : next; }]; },
  useRef: (initial: unknown) => { const index = f.ref++; f.refs[index] ??= { current: initial }; return f.refs[index]; },
  useEffect: (effect: EffectCallback) => { f.effects.push(effect); },
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: f.state, dispatch: f.dispatch }), api: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("./mascot-view", () => ({ DuskMark: () => null }));
vi.mock("./ProIntroduction", () => ({ useCloudPlan: () => ({ view: { kind: "signed-out" }, account: null }) }));
vi.mock("./onboarding/WelcomeGate", () => ({ localDesktopPage: () => true }));
vi.mock("./vps-link/parts", () => ({ deviceWord: () => "Mac" }));
import { track } from "@/lib/analytics";
import { api } from "@/state/store";

const bots = (count: number, turns = 1) => Array.from({ length: count }, (_, i) => ({ tasks: [{ threadId: `t${i}`, usage: { turns } }] }));
let storage: Map<string, string>;
let Card: typeof import("./CloudUpsell").SidebarCloudCard;

const render = () => { f.index = 0; f.ref = 0; f.effects = []; return renderToStaticMarkup(createElement(Card)); };
async function settle() { for (let i = 0; i < 3; i++) { render(); f.effects.forEach(effect => effect()); await Promise.resolve(); } return render(); }
/** a new launch: a fresh module, so nothing held from the last one */
async function launch() { vi.resetModules(); Card = (await import("./CloudUpsell")).SidebarCloudCard; f.values = []; f.refs = []; return settle(); }

/** today on this computer: messages sent, and the last showing's time */
const today = (messages = 1, over: { shown?: number; lastShownAt?: number } = {}) =>
  storage.set(NUDGE_KEY, JSON.stringify({ day: dayKey(Date.now()), sessions: 1, messages, shown: 0, lastShownAt: 0, ...over }));

beforeEach(() => {
  vi.clearAllMocks(); setLocale("en"); storage = new Map(); f.dispatch = vi.fn(); today();
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => {} });
  vi.stubGlobal("window", { duskDesktop: {} });
  f.state = { hydrated: true, bots: bots(1), groups: [], routines: [], config: { onboarding: { ...EMPTY_ONBOARDING, completedAt: "2026-09-01", version: 1, hintsSeen: [] } } };
  vi.mocked(api).mockImplementation(async (_path, init) => {
    f.state.config.onboarding.hintsSeen = JSON.parse(String((init as RequestInit).body)).onboarding.hintsSeen;
    return f.state.config;
  });
});

describe("the dusk cloud offer in the sidebar's spot", () => {
  it("never shows: not the plain card, not someone's own numbers, at no time of day", async () => {
    for (const crew of [bots(1), bots(3), [...bots(1, 25), ...bots(1, 25)]]) {
      f.state.bots = crew;
      for (const day of [() => today(0), () => today(1), () => today(30)]) { day(); expect(await launch()).toBe(""); }
    }
    expect(track).not.toHaveBeenCalledWith("upsell_shown", expect.anything());
    expect(f.state.config.onboarding.hintsSeen).not.toContain("cloud-invested-v1");
  });

  it("never in a store build, nor before the first reply", async () => {
    vi.stubGlobal("document", { documentElement: { dataset: { mobileApp: "ios" } } });
    expect(await launch()).toBe("");
    vi.unstubAllGlobals();
    vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => {} });
    vi.stubGlobal("window", { duskDesktop: {} });
    f.state.bots = [{ tasks: [] }];
    expect(await launch(), "first run").toBe("");
    expect(track).not.toHaveBeenCalledWith("upsell_shown", expect.anything());
  });

  it("steps aside when the corner dusk cloud card has this launch, so only one cloud offer is on screen", async () => {
    vi.stubGlobal("sessionStorage", { getItem: () => "cloud-trial-intro-v1", setItem: () => {} });
    expect(await launch()).toBe("");
    expect(track).not.toHaveBeenCalledWith("upsell_shown", expect.anything());
  });

  it("waits below every threshold", async () => {
    f.state.bots = [...bots(1, 25), ...bots(1, 24)];
    expect(await launch()).not.toContain("cloud-invested");
  });
});
