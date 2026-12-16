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
const derived = { patch: vi.fn(), approvalMode: "ask" } as never;

let root: Root | undefined;
afterEach(() => { flushSync(() => root?.unmount()); root = undefined; document.body.innerHTML = ""; });

function choices(): string[] {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  flushSync(() => root!.render(createElement(WhereModal, { bot, derived, onClose: () => {} })));
  return [...host.querySelectorAll("[data-panel-choice]")].map((row) => row.getAttribute("data-panel-choice")!);
}

describe("where a bot works", () => {
  it("offers no This computer in a browser tab on a Linux server the desktop app did not launch", () => {
    fixture.server = { offersThisComputer: false };
    fixture.capabilities = {
      dictation: { available: false },
      host: { packaged: false, platform: "other", label: "browser" },
      localComputer: { available: false, support: "unsupported", enabled: false, status: "unavailable" },
    };
    expect(choices()).toEqual(["auto", "cloud"]);
  });

  it("offers This PC in the Windows desktop app", () => {
    fixture.server = { offersThisComputer: true };
    fixture.capabilities = {
      dictation: { available: false },
      host: { packaged: true, platform: "win32", label: "Windows" },
      localComputer: { available: true, support: "supported", enabled: true, status: "enabled" },
    };
    const host = document.body;
    expect(choices()).toEqual(["auto", "local", "cloud"]);
    expect(host.querySelector('[data-panel-choice="local"]')?.textContent).toContain("This PC");
  });
});
