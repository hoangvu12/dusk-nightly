// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@/state/store";

vi.stubGlobal("fetch", () => new Promise(() => {}));

const { ToolActivity } = await import("./ToolActivity");
const { AdvancedTurn } = await import("./advanced/AdvancedTurn");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTICE = "context compacted: re-sent the last 2 digests";
const notice: Message = { id: "m1", role: "bot", kind: "activity", at: 1, turnId: "t1", tool: { name: NOTICE, ok: true } };
const call: Message = { id: "m2", role: "bot", kind: "activity", at: 2, turnId: "t1", tool: { name: "Bash", ok: true, itemId: "call_1", input: JSON.stringify({ command: "ls", description: "List files" }) } };

let root: Root | null = null;
const render = async (element: ReturnType<typeof createElement>) => {
  document.body.innerHTML = "";
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => { root!.render(element); });
  return document.body;
};
afterEach(async () => { await act(async () => root?.unmount()); root = null; });

const rowFor = (body: HTMLElement, text: string) => [...body.querySelectorAll("*")].find((node) => node.children.length === 0 && node.textContent === text);

describe("a server notice among tool calls", () => {
  it("reads as one plain line on its own row, while a tool call keeps its tool row", async () => {
    const body = await render(createElement("div", null,
      createElement(ToolActivity, { tool: notice.tool! }),
      createElement(ToolActivity, { tool: call.tool! })));
    const line = rowFor(body, NOTICE)!;
    expect(line.closest("[data-transcript-note]")).not.toBeNull();
    expect(line.closest('[data-testid="tool-activity"]')).toBeNull();
    expect(body.querySelectorAll('[data-testid="tool-activity"]')).toHaveLength(1);
    expect(body.querySelectorAll("[aria-expanded]")).toHaveLength(1);
    expect(body.textContent).not.toContain("No result");
  });

  it("reads as a plain line inside an opened turn, and is not counted as a step", async () => {
    const body = await render(createElement(AdvancedTurn, { turnId: "t1", messages: [notice, call], label: "Worked", startedAt: 0, threadId: "th", forceOpen: true }));
    const line = rowFor(body, NOTICE)!;
    expect(line.closest('[data-testid="tool-activity"]')).toBeNull();
    expect(line.closest("button")).toBeNull();
    expect(body.querySelectorAll('[data-testid="tool-activity"]')).toHaveLength(1);
    expect(body.querySelector(".adv-turn-head")!.textContent).toContain("1 step");
  });
});
