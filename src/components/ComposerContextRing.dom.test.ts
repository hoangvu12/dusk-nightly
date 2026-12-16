// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TaskUsage } from "@/state/store";
import { ComposerContextRing } from "./ComposerContextRing";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | null = null;

const usageWith = (context?: TaskUsage["context"]): TaskUsage => ({ input: 0, output: 0, costUsd: null, turns: 1, ...(context ? { context } : {}) });
const render = async (usage: TaskUsage | undefined) => { await act(async () => root!.render(createElement(ComposerContextRing, { usage }))); };
const ring = () => document.querySelector<HTMLButtonElement>("button");
const card = () => document.querySelector('[role="tooltip"]');
const lines = () => Array.from(card()?.querySelectorAll("span, div:not(:has(*))") ?? [], (node) => node.textContent).filter(Boolean);

beforeEach(() => { root = createRoot(document.body.appendChild(document.createElement("div"))); });
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.replaceChildren(); });

describe("the composer's context ring", () => {
  it("names how full the conversation's context is", async () => {
    await render(usageWith({ tokens: 338_043, window: 1_000_000 }));
    expect(ring()?.getAttribute("aria-label")).toBe("Context window, 34% full");
    expect(card()).toBeNull();
  });

  it("shows the share, the tokens used of the window and the tokens left when pressed", async () => {
    await render(usageWith({ tokens: 338_043, window: 1_000_000 }));
    await act(async () => ring()!.click());
    expect(lines()).toEqual(["Context window", "34%", "338,043 / 1,000,000 tokens", "661,957 tokens remaining"]);
    expect(ring()!.getAttribute("aria-describedby")).toBe(card()!.id);
  });

  it("closes on Escape", async () => {
    await render(usageWith({ tokens: 21_008, window: 258_400 }));
    await act(async () => ring()!.click());
    expect(card()).not.toBeNull();
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(card()).toBeNull();
  });

  it("never reports fewer than no tokens left once the context has outgrown its window", async () => {
    await render(usageWith({ tokens: 260_000, window: 258_400 }));
    await act(async () => ring()!.click());
    expect(lines().at(-1)).toBe("0 tokens remaining");
  });

  it("is absent while the conversation has no context reading, or no window to measure it against", async () => {
    await render(undefined);
    expect(ring()).toBeNull();
    await render(usageWith());
    expect(ring()).toBeNull();
    await render(usageWith({ tokens: 21_008 }));
    expect(ring()).toBeNull();
  });
});
