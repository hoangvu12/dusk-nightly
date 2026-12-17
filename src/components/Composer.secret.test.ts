// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, Message } from "@/state/store";
import { restoreComposerDraft } from "@/lib/drafts";
import { takeOfferedSecret } from "@/lib/composer-secret";
import { setLocale } from "@/lib/i18n";
import { ApiError } from "@/state/api";

const fixture = vi.hoisted(() => ({
  dispatch: vi.fn(),
  bot: null as unknown as Bot,
  vault: [] as Array<{ label: string; bots: string[]; sealed: { purpose: string; target: readonly string[]; values: Record<string, string> } }>,
  refuse: null as Error | null,
}));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({
    state: { ...original.initialState, bots: [fixture.bot], instances: [{ instanceId: "claude-test", driverKind: "claudeAgent", displayName: "Claude", capabilities: { agentsMcp: true } }] },
    dispatch: fixture.dispatch,
  }) };
});
vi.mock("@/lib/sealed-send", () => ({
  sendSealed: (purpose: string, target: readonly string[], values: Record<string, string>, send: (sealed: unknown) => Promise<unknown>) =>
    send({ purpose, target, values }),
}));
vi.mock("@/state/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/api")>(),
  api: async (path: string, init: { method?: string; body?: string }) => {
    if (path !== "/api/saved-secrets" || init.method !== "POST") throw new Error(`unexpected ${path}`);
    if (fixture.refuse) throw fixture.refuse;
    fixture.vault.push(JSON.parse(init.body!));
    return { secret: {} };
  },
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => false }));
vi.mock("./CallView", () => ({ CallButton: () => null }));

import { Composer } from "./Composer";

const KEY = "sk-ant-ZZtestFAKE0123456789";
const card = { id: "card-1", role: "assistant", text: "", createdAt: 1,
  secret: { target: "customSecret", label: "Stripe secret key", description: "" } } as unknown as Message;
const base: Bot = {
  id: "key-bot", threadId: "key-thread", name: "Pepper", title: "", description: "",
  color: "blue", notifications: false, unread: false, busy: false, messages: [],
  modelSelection: { instanceId: "claude-test", model: "fake" },
};
const draftId = `bot:${base.id}:${base.threadId}`;

describe("a key typed into the composer", () => {
  let root: Root;
  let container: HTMLDivElement;

  const mount = (messages: Message[]) => {
    fixture.bot = { ...base, messages };
    flushSync(() => root.render(createElement(Composer, { bot: fixture.bot })));
  };
  const fill = (text: string) => {
    flushSync(() => restoreComposerDraft(draftId, { text, attachments: [] }));
    return container.querySelector("textarea")!;
  };
  const enter = (input: HTMLTextAreaElement) =>
    flushSync(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  const warning = () => container.querySelector("[data-composer-key-warning]");
  const click = (selector: string) => flushSync(() => container.querySelector<HTMLButtonElement>(selector)!.click());
  const sends = () => fixture.dispatch.mock.calls.map(([action]) => action).filter((action) => action.type === "send");

  beforeEach(() => {
    setLocale("en");
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    restoreComposerDraft(draftId, { text: "", attachments: [] });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    container.remove();
    restoreComposerDraft(draftId, { text: "", attachments: [] });
    takeOfferedSecret(card.id);
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("is not sent; with a Secrets card open, the safe choice moves it into the card and keeps the other words", () => {
    mount([card]);
    const input = fill(`here is the key ${KEY}`);
    enter(input);
    expect(sends()).toEqual([]);
    expect(warning()?.textContent).toContain("Put it in the Stripe secret key card instead");
    click("[data-key-keep-out]");
    expect(sends()).toEqual([]);
    expect(takeOfferedSecret(card.id)).toBe(KEY);
    expect(input.value).toBe("here is the key");
    expect(warning()).toBeNull();
  });

  it("moves one key into the card and leaves a second in the words, to be asked about on the next send", () => {
    const second = "sk-ant-ZZtestOTHER9876543210";
    mount([card]);
    const input = fill(`${KEY} and ${second}`);
    enter(input);
    click("[data-key-keep-out]");
    expect(takeOfferedSecret(card.id)).toBe(KEY);
    expect(input.value).toBe(`and ${second}`);
    enter(input);
    expect(sends()).toEqual([]);
    expect(warning()).not.toBeNull();
  });

  it("closes on Escape without sending or changing the words", () => {
    mount([card]);
    const input = fill(`deploy with ${KEY}`);
    enter(input);
    flushSync(() => warning()!.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(warning()).toBeNull();
    expect(sends()).toEqual([]);
    expect(input.value).toBe(`deploy with ${KEY}`);
  });

  it("is sent word for word only after Send anyway", () => {
    mount([card]);
    enter(fill(KEY));
    click("[data-key-send-anyway]");
    expect(sends()).toEqual([expect.objectContaining({ botId: base.id, text: KEY })]);
    expect(takeOfferedSecret(card.id)).toBeUndefined();
  });

  it("leaves ordinary words alone", () => {
    mount([card]);
    enter(fill("the key is in Settings"));
    expect(warning()).toBeNull();
    expect(sends()).toEqual([expect.objectContaining({ text: "the key is in Settings" })]);
  });

  const MARKER = "FAKECOMPOSERMARKER";
  const VAULT_KEY = `sk-or-v1-${"0".repeat(20)}${MARKER}${"0".repeat(25)}9f3a`;
  const dialog = () => document.querySelector<HTMLElement>('[data-panel-modal="vault-key"]');
  const press = (selector: string) => flushSync(() => document.querySelector<HTMLButtonElement>(selector)!.click());
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
  const paste = (text: string, at = container.querySelector("textarea")!.value.length) => {
    const box = container.querySelector("textarea")!;
    box.setSelectionRange(at, at);
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: (type: string) => (type === "text/plain" ? text : ""), files: [], items: [], types: ["text/plain"] } });
    flushSync(() => box.dispatchEvent(event));
    return event;
  };

  describe("with no Secrets card waiting", () => {
    afterEach(() => { fixture.vault = []; fixture.refuse = null; });

    it("a pasted key opens That looks like a key with the key masked and a suggested name, and lands nowhere yet", () => {
      mount([]);
      fill("use ");
      expect(paste(VAULT_KEY).defaultPrevented).toBe(true);
      expect(dialog()?.textContent).toContain("That looks like a key");
      expect(dialog()?.querySelector("[data-vault-key-masked]")?.textContent).toBe("sk-or-v1••••9f3a");
      expect(dialog()?.querySelector<HTMLInputElement>("[data-vault-key-name]")?.value).toBe("OPENROUTER_API_KEY");
      expect(document.body.innerHTML).not.toContain(MARKER);
      expect(container.querySelector("textarea")!.value).toBe("use ");
    });

    it("Store in vault keeps the key in the Vault for this bot and sends only its name", async () => {
      mount([]);
      fill("use ");
      paste(VAULT_KEY);
      press("[data-vault-key-store]");
      await settle();
      expect(fixture.vault).toEqual([{ label: "OPENROUTER_API_KEY", bots: [base.id], sealed: { purpose: "vault.secret", target: ["openrouter_api_key"], values: { value: VAULT_KEY } } }]);
      expect(sends()).toEqual([expect.objectContaining({ botId: base.id, text: "use [OPENROUTER_API_KEY](duskbot://vault/OPENROUTER_API_KEY)" })]);
      expect(JSON.stringify(sends())).not.toContain(MARKER);
      await expect.poll(dialog).toBeNull();
    });

    it("stores under the name the person gives it", async () => {
      mount([]);
      paste(VAULT_KEY);
      const name = dialog()!.querySelector<HTMLInputElement>("[data-vault-key-name]")!;
      flushSync(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Notes key");
        name.dispatchEvent(new Event("input", { bubbles: true }));
      });
      press("[data-vault-key-store]");
      await settle();
      expect(fixture.vault.map((stored) => stored.label)).toEqual(["Notes key"]);
      expect(sends()).toEqual([expect.objectContaining({ text: "[Notes key](duskbot://vault/Notes%20key)" })]);
    });

    it("Paste as is lands the words unchanged, and sending them asks nothing more", async () => {
      mount([]);
      const input = fill("use ");
      paste(VAULT_KEY);
      press("[data-vault-key-as-is]");
      await expect.poll(dialog).toBeNull();
      expect(input.value).toBe(`use ${VAULT_KEY}`);
      enter(input);
      expect(dialog()).toBeNull();
      expect(sends()).toEqual([expect.objectContaining({ text: `use ${VAULT_KEY}` })]);
      expect(fixture.vault).toEqual([]);
    });

    it("with Home offline, says so beside Store in vault and keeps the dialog, its name and the words", async () => {
      mount([]);
      const input = fill("use ");
      paste(VAULT_KEY);
      fixture.refuse = new ApiError("Home is offline, so the Vault can't be read until it is back.", 503, { code: "home_offline" });
      press("[data-vault-key-store]");
      await settle();
      expect(dialog()?.querySelector("[data-vault-key-error]")?.textContent).toBe("Home is offline, so nothing was stored. Try again once it's back.");
      expect(dialog()?.querySelector<HTMLInputElement>("[data-vault-key-name]")?.value).toBe("OPENROUTER_API_KEY");
      expect(input.value).toBe("use ");
      expect(sends()).toEqual([]);

      fixture.refuse = null;
      press("[data-vault-key-store]");
      await settle();
      expect(sends()).toEqual([expect.objectContaining({ text: "use [OPENROUTER_API_KEY](duskbot://vault/OPENROUTER_API_KEY)" })]);
    });

    it("a key typed and sent opens the same dialog, whose Send as is sends the words as typed", () => {
      mount([]);
      enter(fill(`deploy with ${VAULT_KEY}`));
      expect(sends()).toEqual([]);
      expect(dialog()?.querySelector("[data-vault-key-as-is]")?.textContent).toBe("Send as is");
      press("[data-vault-key-as-is]");
      expect(sends()).toEqual([expect.objectContaining({ text: `deploy with ${VAULT_KEY}` })]);
    });

    it("a JWT counts as a key, as the token it is", () => {
      mount([]);
      paste("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.FAKEsignature0123");
      expect(dialog()?.querySelector<HTMLInputElement>("[data-vault-key-name]")?.value).toBe("ACCESS_TOKEN");
    });

    it.each([
      ["prose with long words", "Pneumonoultramicroscopicsilicovolcanoconiosis outlasts antidisestablishmentarianism, a risk-free task-skipping bet"],
      ["a URL without credentials", "https://docs.example.com/getting-started/install?tab=linux&step=2#configure-the-server"],
      ["a git hash", "Fixed in 599d5ef91a3c2b7e4d8f0a6b1c9e2d3f4a5b6c7d on main"],
      ["a UUID", "Thread 3f0c2b1e-9d1a-4c55-8a51-0a3a6f1e2b7c is done"],
      ["a base64 blob in a code fence", "```\nQUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0NTY3ODk=\n```"],
      ["a JWT-looking string without a known prefix", "abcDEF1234567890.ghiJKL1234567890.mnoPQR1234567890"],
    ])("%s never opens it, pasted or sent", (_kind, text) => {
      mount([]);
      fill("");
      expect(paste(text).defaultPrevented).toBe(false);
      expect(dialog()).toBeNull();
      enter(fill(text));
      expect(dialog()).toBeNull();
      expect(sends()).toEqual([expect.objectContaining({ text })]);
    });
  });
});
