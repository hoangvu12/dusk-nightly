// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Preferences = typeof import("./sidebar-preferences");

const roots: Root[] = [];

async function load(): Promise<Preferences> {
  vi.resetModules();
  return import("./sidebar-preferences");
}

const densityOf = (preferences: Preferences) => () => preferences.useSidebarDensity();

async function mount(preferences: Preferences): Promise<HTMLElement> {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(createElement(densityOf(preferences))));
  return host;
}

async function otherWindowWrites(key: string, storageArea: Storage = localStorage) {
  await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key, storageArea })); });
}

afterEach(async () => {
  await act(async () => { for (const root of roots.splice(0)) root.unmount(); });
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("shared sidebar density store", () => {
  it("defaults to comfortable and reads a density saved before the first render", async () => {
    const fresh = await load();
    expect((await mount(fresh)).textContent).toBe("comfortable");

    localStorage.setItem(fresh.SIDEBAR_DENSITY_KEY, "avatars");
    const saved = await load();
    expect((await mount(saved)).textContent).toBe("icons");
    expect(renderToString(createElement(densityOf(saved)))).toBe("comfortable");
  });

  it("persists a choice and redraws every mounted consumer", async () => {
    const preferences = await load();
    const sidebar = await mount(preferences);
    const settings = await mount(preferences);

    await act(async () => preferences.setSidebarDensity("icons"));
    expect(localStorage.getItem(preferences.SIDEBAR_DENSITY_KEY)).toBe("avatars");
    expect([sidebar.textContent, settings.textContent]).toEqual(["icons", "icons"]);

    await act(async () => preferences.setSidebarDensity("comfortable"));
    expect([sidebar.textContent, settings.textContent]).toEqual(["comfortable", "comfortable"]);
    expect((await mount(await load())).textContent).toBe("comfortable");
  });

  it("follows another window's change over this window's choice, ignoring unrelated storage", async () => {
    const preferences = await load();
    const sidebar = await mount(preferences);
    await act(async () => preferences.setSidebarDensity("comfortable"));

    localStorage.setItem(preferences.SIDEBAR_DENSITY_KEY, "avatars");
    await otherWindowWrites(preferences.SIDEBAR_DENSITY_KEY);
    expect(sidebar.textContent).toBe("icons");

    localStorage.setItem(preferences.SIDEBAR_DENSITY_KEY, "comfortable");
    await otherWindowWrites("other-key");
    await otherWindowWrites(preferences.SIDEBAR_DENSITY_KEY, sessionStorage);
    expect(sidebar.textContent).toBe("icons");
  });

  it("keeps the choice for this session when storage rejects writes", async () => {
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const preferences = await load();
    const sidebar = await mount(preferences);
    await act(async () => preferences.setSidebarDensity("icons"));
    expect(sidebar.textContent).toBe("icons");
  });
});
