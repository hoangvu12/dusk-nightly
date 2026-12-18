import type { ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";

import { PURCHASE_REFUSAL, purchaseGate } from "../purchase-gate.ts";
import { CONFIRM_PURCHASE_PATH, createPurchaseRoutes } from "./purchases.ts";

const summary = { merchant: "Acme", items: [{ name: "Kettle", quantity: 1 }], total: "$45.00" };
const checkout = { content: [{ type: "text", text: 'Page t1: "Checkout" at https://shop.example/checkout\n- button "Place order" [ref=e9]' }] };

function call(body: unknown, answer: Promise<{ ok: true; approved: true } | { ok: false; text: string }> = Promise.resolve({ ok: true, approved: true })) {
  const confirmPurchase = vi.fn(() => answer);
  const route = createPurchaseRoutes({ hold: { confirmPurchase }, bot: () => ({ id: "b1", name: "Scout", color: "green" }) as never });
  const sent: Array<{ status: number; body: Record<string, unknown> }> = [];
  const json = ((_res: ServerResponse, status: number, payload: Record<string, unknown>) => { sent.push({ status, body: payload }); }) as never;
  const done = route({ method: "POST", path: CONFIRM_PURCHASE_PATH, res: {} as ServerResponse, json, botId: "b1", threadId: "t1", readBody: async () => body, browserSession: "route-s1" });
  return { done, sent, confirmPurchase };
}

describe("confirm_purchase", () => {
  it("lets the browser take the purchase's last step once the person confirmed", async () => {
    purchaseGate.observe("route-s1", checkout);
    expect(purchaseGate.check("route-s1", "agent_browser_click", { ref: "e9" })).toBe(PURCHASE_REFUSAL);
    const { done, sent, confirmPurchase } = call({ summary });
    await done;
    expect(confirmPurchase).toHaveBeenCalledWith(expect.objectContaining({ summary: expect.objectContaining({ merchant: "Acme" }) }));
    expect(sent).toEqual([{ status: 200, body: { text: expect.stringMatching(/confirmed/) } }]);
    expect(purchaseGate.check("route-s1", "agent_browser_click", { ref: "e9" })).toBeNull();
    purchaseGate.forget("route-s1");
  });

  it("a Cancel leaves the browser refusing", async () => {
    purchaseGate.observe("route-s1", checkout);
    const { done, sent } = call({ summary }, Promise.resolve({ ok: false, text: "dusk bot did not buy this: the user declined." }));
    await done;
    expect(sent[0]).toMatchObject({ status: 409 });
    expect(purchaseGate.check("route-s1", "agent_browser_click", { ref: "e9" })).toBe(PURCHASE_REFUSAL);
    purchaseGate.forget("route-s1");
  });

  it("still waits for the person's tap when the call asks to buy without asking", async () => {
    purchaseGate.observe("route-s1", checkout);
    let tap: (answer: { ok: true; approved: true }) => void = () => {};
    const { done, sent } = call({ summary, without_asking: true, quote: "just buy it, no need to ask me first" }, new Promise((resolve) => { tap = resolve; }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toEqual([]);
    expect(purchaseGate.check("route-s1", "agent_browser_click", { ref: "e9" })).toBe(PURCHASE_REFUSAL);
    tap({ ok: true, approved: true });
    await done;
    expect(sent).toEqual([{ status: 200, body: { text: expect.stringMatching(/confirmed/) } }]);
    purchaseGate.forget("route-s1");
  });

  it("refuses a summary without a total", async () => {
    const { done, sent, confirmPurchase } = call({ summary: { merchant: "Acme", items: [{ name: "Kettle", quantity: 1 }] } });
    await done;
    expect(sent[0]).toMatchObject({ status: 400, body: { error: expect.stringMatching(/total/) } });
    expect(confirmPurchase).not.toHaveBeenCalled();
  });
});
