// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { VaultContacts } from "./VaultContacts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const asha = {
  id: "c1", name: "Asha Rao", relation: "Sister", emails: ["asha@example.test", "asha.work@example.test"], phones: ["+351 900 000 000"], addresses: [],
  updatedAt: 1,
};
let answer: () => Response;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  answer = () => reply(200, { contacts: [asha] });
  vi.stubGlobal("fetch", vi.fn(async () => answer()));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

const render = async () => {
  await act(async () => { root.render(createElement(VaultContacts)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

it("lists each contact with how much is saved, never the details themselves", async () => {
  await render();
  const text = host.textContent ?? "";
  expect(text).toContain("Asha Rao");
  expect(text).toContain("Sister");
  expect(text).toContain("2 emails, 1 phone");
  expect(text).not.toContain("asha@example.test");
  expect(text).not.toContain("+351");
});

it("shows nothing where there is no address book", async () => {
  answer = () => reply(404, { error: "not found" });
  await render();
  expect(host.textContent).toBe("");
});
