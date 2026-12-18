// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, InstanceInfo, Message } from "@/state/store";

const fixture = vi.hoisted(() => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  return { dispatch: vi.fn(), bots: [] as Bot[], instances: [] as InstanceInfo[] };
});
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({ state: { ...original.initialState, config: {}, instances: fixture.instances, bots: fixture.bots }, dispatch: fixture.dispatch }) };
});
vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useDesktopCapabilities: () => ({ capabilities: { dictation: { available: false }, host: { packaged: true, platform: "darwin" }, localComputer: { available: true } }, ready: true }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

const { FailedReplyCard } = await import("./FailedReplyCard");
const { trailingRows } = await import("@/lib/failed-reply");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T0 = Date.now();
const engine = (instanceId: string, driverKind: string, displayName: string, model: { id: string; label: string }): InstanceInfo => ({
  instanceId, driverKind, displayName, access: "subscription", snapshot: { state: "available", authenticated: true },
  models: { default: model.id, options: [model] },
} as unknown as InstanceInfo);
const pi = engine("pi", "pi", "pi", { id: "text-model-1", label: "Text Model 1" });
const claude = engine("claude", "claudeAgent", "Claude", { id: "sonnet", label: "Sonnet" });

const ask: Message = { id: "ask", role: "user", kind: "text", at: T0 + 1, text: "hi" };
let seq = 0;
const failed = (cause: string, patch: Partial<NonNullable<Message["tool"]>> = {}): Message => ({
  id: `failed-${++seq}`, role: "bot", kind: "activity", at: T0 + 2, tool: { name: `error: ${cause}`, ok: false, errorRef: "D-7F3K", ...patch },
});

let root: ReturnType<typeof createRoot> | null = null;
const show = async (on: InstanceInfo, message: Message) => {
  fixture.instances = [on];
  fixture.bots = [{ id: "echo", name: "Echo", modelSelection: { instanceId: on.instanceId, model: on.models.default } } as Bot];
  document.body.innerHTML = "";
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => { root!.render(createElement(FailedReplyCard, { rows: trailingRows([ask, message]), botId: "echo", threadId: "main", onRetry: vi.fn() })); });
  const card = document.querySelector("[data-chat-error]")!;
  return { text: card.textContent ?? "", buttons: [...card.querySelectorAll<HTMLButtonElement>("button:not([aria-label])")] };
};
const labels = (buttons: HTMLButtonElement[]) => buttons.map((button) => button.textContent);

beforeEach(() => fixture.dispatch.mockClear());
afterEach(async () => { await act(async () => root?.unmount()); root = null; });

describe("a failure card says why the engine refused, in the provider's own words", () => {
  it("names the model the provider refused, beside the reference code, and opens the bot's model setting", async () => {
    const { text, buttons } = await show(pi, failed("400 This is not a chat model and thus not supported in the v1/chat/completions endpoint. Did you mean to use v1/completions?"));
    expect(text).toContain("This is not a chat model and thus not supported in the v1/chat/completions endpoint");
    expect(text).toContain("Text Model 1");
    expect(text).toContain("Ref D-7F3K");
    expect(text).not.toContain("Your bot couldn't finish this reply");
    expect(labels(buttons)).toEqual(["Choose another model"]);
    await act(async () => buttons[0]!.click());
    expect(fixture.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "toggleSettings", open: true, section: "model", botId: "echo" }));
  });

  it("says a login the engine still reads as signed in has expired, and opens the engine's sign-in", async () => {
    const { text, buttons } = await show(claude, failed('API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please obtain a new token or refresh your existing token."}}',
      { reason: "signed_out", setup: true }));
    expect(text).toContain("OAuth token has expired");
    expect(text).not.toContain("authentication_error");
    expect(labels(buttons)).toEqual(["Sign in"]);
    await act(async () => buttons[0]!.click());
    expect(fixture.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "toggleAppSettings", open: true, section: "engines" }));
  });

  it("never shows a secret the provider's words carry", async () => {
    const { text } = await show(pi, failed('API Error: 400 {"error":{"message":"Unknown model for key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"}}', { reason: "model_not_found" }));
    expect(text).toContain("Unknown model for key");
    expect(text).not.toContain("abcdefghijklmnop");
  });

  it("keeps today's sentence when the engine said nothing useful", async () => {
    for (const cause of ["pi turn failed", "TypeError: Cannot read properties of undefined (reading 'id')", "request to https://api.example.com/v1/chat failed, reason: socket hang up"]) {
      const { text, buttons } = await show(pi, failed(cause));
      expect(text, cause).toContain("Your bot couldn't finish this reply. Try again.");
      expect(text).toContain("Ref D-7F3K");
      expect(labels(buttons)).toEqual(["Try again"]);
    }
  });
});
