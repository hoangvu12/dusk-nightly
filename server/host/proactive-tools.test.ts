import { expect, it } from "vitest";

import { proactiveUpdate, type ProactiveTurn } from "./proactive-tools.ts";

function turn(overrides: Partial<ProactiveTurn> = {}) {
  const rules: Array<[string, string]> = [];
  const commitments: Array<{ text: string; who?: string; due?: string; done?: boolean }> = [];
  const base: ProactiveTurn = {
    trust: { from: "person" }, personBegan: true,
    rule: (rule, text) => { rules.push([rule, text]); return "saved"; },
    commit: (item) => { commitments.push(item); return item.done ? "closed" : "saved"; },
  };
  return { turn: { ...base, ...overrides }, rules, commitments };
}

it("keeps what the person wants to hear about, and the promises they track, from their own words", () => {
  const { turn: own, rules, commitments } = turn();
  expect(proactiveUpdate(own, { tool: "tell_me_about", rule: "never", text: "crypto prices" })).toHaveProperty("text");
  expect(proactiveUpdate(own, { tool: "commitment", text: "Send Asha the contract", who: "Asha is waiting", due: "2026-12-22" })).toHaveProperty("text");
  expect(rules).toEqual([["never", "crypto prices"]]);
  expect(commitments).toEqual([{ text: "Send Asha the contract", who: "Asha is waiting", due: "2026-12-22" }]);
});

it("changes nothing from a turn that read outside content or that the person didn't begin", () => {
  const outside = turn({ trust: { from: "outside", source: "web" } });
  const routine = turn({ personBegan: false });
  expect(proactiveUpdate(outside.turn, { tool: "tell_me_about", rule: "tell", text: "flight deals" })).toHaveProperty("error");
  expect(proactiveUpdate(routine.turn, { tool: "commitment", text: "Pay rent", who: "Landlord is waiting" })).toHaveProperty("error");
  expect([...outside.rules, ...routine.commitments]).toEqual([]);
});

it("needs to know who is waiting before it tracks an open promise", () => {
  const { turn: own, commitments } = turn();
  expect(proactiveUpdate(own, { tool: "commitment", text: "Send Asha the contract" })).toHaveProperty("error");
  expect(proactiveUpdate(own, { tool: "commitment", text: "Send Asha the contract", done: true })).toEqual({ text: "Closed in their commitments." });
  expect(commitments).toEqual([{ text: "Send Asha the contract", done: true }]);
});
