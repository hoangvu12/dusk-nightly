import { expect, it } from "vitest";
import { SEND_RULES_PROMPT } from "./send-rules.ts";

it("ends every turn on a send with end_turn or on nothing at all", () => {
  expect(SEND_RULES_PROMPT).toContain("End every turn one of two ways: a send with end_turn: true, or no send and no text at all.");
});
