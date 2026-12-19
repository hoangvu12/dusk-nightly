import { describe, expect, it } from "vitest";
import type { Message } from "@/state/store";
import { optimisticMessageId } from "@/state/optimistic-send";
import { CONTINUE_CLIP, continueDraft } from "./room-continue";

const nova = { botId: "nova", name: "Nova", color: "lime" } as Message["from"];
let at = 0;
const line = (over: Partial<Message>): Message => ({ id: `m${++at}`, role: "user", kind: "text", at, ...over }) as Message;

describe("continue with a bot", () => {
  it("leads with the room, labels speakers with the viewer as Me, and leaves a blank line to type on", () => {
    const messages = [
      line({ text: " check the launch date " }),
      line({ role: "bot", from: nova, text: "It is 3 March." }),
      line({ text: "From Mei", sender: { name: "Mei", id: "mei@x" } }),
      line({ text: "Mine", sender: { name: "Ana", id: "ana@x" } }),
    ];
    expect(continueDraft("From the room Launch:", messages, "ana@x", "Me"))
      .toBe("From the room Launch:\nMe: check the launch date\nNova: It is 3 March.\nMei: From Mei\nMe: Mine\n\n");
  });

  it("keeps the last eight finished text entries, clipped at 1,200 characters", () => {
    const skipped = [
      line({ role: "bot", kind: "activity", text: "Read a file" }),
      line({ text: "photo", attachments: [{ name: "a.png" }] as Message["attachments"] }),
      line({ text: "   " }),
      line({ text: "queued", queued: true }),
      line({ id: optimisticMessageId("s1"), sendId: "s1", text: "sending" }),
      line({ role: "bot", text: "no author" }),
    ];
    const said = Array.from({ length: 10 }, (_, i) => line({ text: `say ${i}` }));
    const long = line({ text: "x".repeat(CONTINUE_CLIP + 5) });
    const draft = continueDraft("Lead", [...said, ...skipped, long], null, "Me");
    expect(draft.split("\n").slice(1, -2)).toEqual([...said.slice(3).map((m) => `Me: ${m.text}`), `Me: ${"x".repeat(CONTINUE_CLIP)}…`]);
  });

  it("is only the lead when nothing in the room can be carried", () => {
    expect(continueDraft("Lead", [line({ role: "bot", kind: "activity", text: "x" })], null, "Me")).toBe("Lead\n\n");
  });
});
