import { describe, expect, it } from "vitest";
import type { Message } from "@/state/store";
import { PERSON_STOPPED_TURN_NAME } from "../../shared/client-cancel";
import { personStoppedLastTurn } from "./stop-tail";

const row = (id: string, extra: Partial<Message>): Message => ({ id, role: "bot", kind: "text", at: 1, ...extra } as Message);
const asked = row("u", { role: "user", text: "Write the report" });
const stopped = row("s", { kind: "activity", tool: { name: PERSON_STOPPED_TURN_NAME } });

describe("the stop at the end of a chat", () => {
  it("is the last word once the person stopped the turn", () => {
    expect(personStoppedLastTurn([asked, stopped, row("d", { kind: "digest" })])).toBe(true);
    expect(personStoppedLastTurn([stopped, asked])).toBe(false);
  });
});
