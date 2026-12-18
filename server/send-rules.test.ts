import { expect, it } from "vitest";
import { SEND_RULES_PROMPT } from "./send-rules.ts";

it("ends every turn on a send with end_turn or on nothing at all", () => {
  expect(SEND_RULES_PROMPT).toContain("End every turn with a send that has end_turn: true, or with no text at all after your last step.");
});
