// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const { ComputersGroup } = await import("./ComputersSettings");

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("adds an SSH box that signs in with a token, sending the token as the secret and no user in the address", async () => {
  const posted: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/computers" && init?.method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ computer: { id: "abcdefabcdef", kind: "ssh", name: "Token box", address: "203.0.113.7:2222", alias: "dusk-computer-abcdefabcdef" } }), { status: 201 });
    }
    if (path === "/api/computers") return new Response(JSON.stringify({ computers: [] }));
    throw new Error(`Unexpected fixture request: ${path}`);
  }));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(ComputersGroup)); });
    await act(async () => { (document.querySelector('[data-panel-action="add-computer"]') as HTMLElement).click(); });
    const dialog = () => document.querySelector('[data-panel-modal="add-computer"]')!;
    expect(dialog().querySelector("textarea")).not.toBeNull();

    const token = [...dialog().querySelectorAll("button")].find((button) => button.textContent === "Token")!;
    await act(async () => { token.click(); });
    expect(dialog().querySelector("textarea")).toBeNull();
    const [name, address, secret] = [...dialog().querySelectorAll("input")] as HTMLInputElement[];
    expect(secret!.type).toBe("password");
    expect(address!.placeholder).not.toContain("@");

    await act(async () => {
      typeInto(name!, "Token box");
      typeInto(address!, "203.0.113.7:2222");
      typeInto(secret!, "tok_0123456789abcdef");
    });
    const add = [...dialog().querySelectorAll("button")].find((button) => button.textContent === "Add")!;
    await act(async () => { add.click(); });
    expect(posted).toEqual([{ kind: "ssh", login: "token", name: "Token box", address: "203.0.113.7:2222", secret: "tok_0123456789abcdef" }]);
    expect(container.textContent).toContain("Token box");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
