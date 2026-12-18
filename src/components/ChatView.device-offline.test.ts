// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { BotEditorStore, initialState, type AppState, type Bot, type Message } from "../state/store";
import { ChatView } from "./ChatView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => { if (root) act(() => root!.unmount()); root = undefined; vi.unstubAllGlobals(); document.body.innerHTML = ""; });

it("in a bot's chat whose device is offline, says so where the composer was and sends nothing; the composer comes back with the device", async () => {
  setLocale("en");
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const hello: Message = { id: "hello", kind: "text", role: "bot", text: "Hi there", at: 1 };
  const bot: Bot = { id: "bot", threadId: "thread", name: "Juniper", title: "", description: "", color: "green", deviceOffline: true,
    modelSelection: { instanceId: "fake", model: "fake" }, notifications: true, unread: false, messages: [hello], activeLeafId: hello.id };
  let state: AppState = { ...initialState, connected: true, selectedId: bot.id, bots: [bot] };
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const draw = () => root!.render(createElement(BotEditorStore, { value: { state, dispatch: vi.fn(),
    flushBotPatches: async () => null, refreshInstances: async () => {}, refreshModels: async () => {} },
    children: createElement(ChatView, { bot: state.bots[0]! }) }));
  await act(async () => draw());

  expect(host.querySelector('[data-mid="hello"]'), "the chat still shows").not.toBeNull();
  expect(host.querySelector("[role=status][data-device-offline-composer]")?.textContent).toBe("Juniper lives on a device that's offline. You can write again once it's back.");
  expect(host.querySelector("[data-tour=composer] textarea"), "nothing to send from").toBeNull();

  state = { ...state, bots: [{ ...bot, deviceOffline: false }] };
  await act(async () => draw());
  expect(host.querySelector("[data-device-offline-composer]")).toBeNull();
  expect(host.querySelector("[data-tour=composer] textarea")).not.toBeNull();
});
