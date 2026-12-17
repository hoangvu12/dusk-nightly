// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, InstanceInfo } from "@/state/store";

const fixture = vi.hoisted(() => ({ server: {} as Record<string, unknown>, capabilities: {} as unknown }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    useStore: () => ({
      state: {
        ...original.initialState,
        config: { ...original.initialState.config, ...fixture.server },
        instances: [{
          instanceId: "claude", driverKind: "claudeAgent", displayName: "Claude", snapshot: { state: "available" },
          capabilities: { localComputerMcp: true, browserMcp: true },
        } as InstanceInfo],
      },
      dispatch: vi.fn(),
    }),
  };
});
vi.mock("../../DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../DesktopCapabilities")>(),
  useDesktopCapabilities: () => ({ capabilities: fixture.capabilities, ready: true }),
}));

const { WhereModal } = await import("./WhereModal");

const bot = {
  id: "scout", threadId: "thread-scout", name: "Scout", title: "", description: "", color: "green", notifications: true,
  unread: false, messages: [], modelSelection: { instanceId: "claude", model: "claude-opus-5-5" },
} as Bot;
const patch = vi.fn();
const derived = { patch, approvalMode: "ask" } as never;

let root: Root | undefined;
afterEach(() => { flushSync(() => root?.unmount()); root = undefined; document.body.innerHTML = ""; patch.mockReset(); });

function choices(shown: Bot = bot): string[] {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  flushSync(() => root!.render(createElement(WhereModal, { bot: shown, derived, onClose: () => {} })));
  return [...host.querySelectorAll("[data-panel-choice]")].map((row) => row.getAttribute("data-panel-choice")!);
}
const headlessServer = () => {
  fixture.server = { offersThisComputer: false };
  fixture.capabilities = {
    dictation: { available: false },
    host: { packaged: false, platform: "other", label: "browser" },
    localComputer: { available: false, support: "unsupported", enabled: false, status: "unavailable" },
  };
};
const checked = () => document.querySelector('[data-panel-choice][aria-checked="true"]')?.getAttribute("data-panel-choice");

describe("where a bot works", () => {
  it("offers no This computer, and offers Off, in a browser tab on a server the desktop app did not launch", () => {
    headlessServer();
    expect(choices()).toEqual(["auto", "cloud", "off"]);
  });

  it("saves Off as no computer at all", () => {
    headlessServer();
    choices();
    flushSync(() => (document.querySelector('[data-panel-choice="off"]') as HTMLElement).click());
    expect(patch).toHaveBeenCalledWith({ computer: "off" });
  });

  it("shows a bot set to This computer on a server without one as choosing for itself, and says why", () => {
    headlessServer();
    expect(choices({ ...bot, computer: "local" })).toEqual(["auto", "cloud", "off"]);
    expect(checked()).toBe("auto");
    expect(document.querySelector("[data-panel-this-computer-gone]")?.textContent).toContain("dusk bot isn't running in the desktop app here");
    flushSync(() => (document.querySelector('[data-panel-choice="auto"]') as HTMLElement).click());
    expect(patch).toHaveBeenCalledWith({ computer: null });
  });

  it("still offers Let it choose to a bot switched Off, so it can go back", () => {
    headlessServer();
    expect(choices({ ...bot, computer: "off" })).toEqual(["auto", "cloud", "off"]);
    expect(checked()).toBe("off");
    flushSync(() => (document.querySelector('[data-panel-choice="auto"]') as HTMLElement).click());
    expect(patch).toHaveBeenCalledWith({ computer: null });
  });

  it("offers This PC in the Windows desktop app", () => {
    fixture.server = { offersThisComputer: true };
    fixture.capabilities = {
      dictation: { available: false },
      host: { packaged: true, platform: "win32", label: "Windows" },
      localComputer: { available: true, support: "supported", enabled: true, status: "enabled" },
    };
    const host = document.body;
    expect(choices()).toEqual(["auto", "local", "cloud", "off"]);
    expect(host.querySelector('[data-panel-choice="local"]')?.textContent).toContain("This PC");
  });
});
