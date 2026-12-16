// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InlineReport } from "../ComputerPanel";

const f = vi.hoisted(() => ({ dispatch: vi.fn() }));

vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    useStore: () => ({
      state: { ...original.initialState, config: { ...original.initialState.config, offersThisComputer: false } },
      dispatch: f.dispatch,
    }),
  };
});
vi.mock("../DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("../DesktopCapabilities")>(),
  useDesktopCapabilities: () => ({
    capabilities: {
      dictation: { available: false },
      host: { packaged: false, platform: "other", label: "browser" },
      localComputer: { available: false, support: "unsupported", enabled: false, status: "unavailable" },
    },
    ready: true,
  }),
}));
vi.mock("../ComputerPanel", () => ({
  ComputerPanel: ({ onReport }: { onReport: (report: InlineReport) => void }) => {
    useEffect(() => { onReport({ stage: "asleep", detail: null, noComputer: true }); }, [onReport]);
    return null;
  },
}));

const { ComputerTab } = await import("./ComputerTab");
const { linkTarget, usePanelLink } = await import("./panel-link");
const { pendingPanelModal, takePanelModalRequest } = await import("./modals/panel-modal");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BOT = {
  id: "pepper", threadId: "t1", name: "Pepper", title: "", description: "", color: "orange", notifications: true,
  unread: false, messages: [], modelSelection: { instanceId: "claude", model: "claude-opus-5-5" },
} as never;
const DERIVED = { patch: vi.fn(), approvalMode: "ask" } as never;

let host: HTMLDivElement, root: Root;
let link: ReturnType<typeof usePanelLink> = null;
function LinkProbe() {
  link = usePanelLink();
  return null;
}

beforeEach(() => {
  f.dispatch.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("the Computer tab of a bot with no computer here", () => {
  it("says so and opens Where it works from its button, instead of a caption over nothing", async () => {
    await act(async () => { root.render([createElement(ComputerTab, { key: "tab", bot: BOT, derived: DERIVED }), createElement(LinkProbe, { key: "probe" })]); });
    expect(host.querySelector("[data-panel-screen-of]")).toBeNull();
    expect(host.querySelector("[data-panel-empty=no-computer]")?.textContent).toContain("Pepper has no computer to use here yet.");

    const button = [...host.querySelectorAll("button")].find((one) => one.textContent === "Choose where it works");
    await act(async () => { button!.click(); });
    expect(f.dispatch).toHaveBeenCalledWith({ type: "toggleSettings", open: true, section: "access", botId: "pepper" });
    linkTarget("access", link);
    const asked = pendingPanelModal();
    expect(asked?.page).toBe("where");
    takePanelModalRequest(asked!);
  });
});
