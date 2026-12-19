import { describe, expect, it } from "vitest";
import { parseChatCommand, sinceCleared } from "./chat-commands.ts";

describe("parseChatCommand", () => {
  it("reads /clear, /new and /reset alone, with a chat app's handle, as the reset", () => {
    for (const text of ["/clear", "/new", " /reset ", "/NEW@dusk_bot"]) expect(parseChatCommand(text), text).toEqual({ kind: "clear" });
  });

  it("leaves everything else as words for the bot, /compact included", () => {
    for (const text of ["/new please", "start /new", "/compact", "/compress the vendor emails", "/newer", "hello"]) expect(parseChatCommand(text), text).toBeNull();
  });
});

describe("sinceCleared", () => {
  const said = (id: string) => ({ id, kind: "text" });
  const reset = (id: string) => ({ id, kind: "compaction", compaction: { cleared: true as const } });

  it("keeps only what came after the latest reset", () => {
    expect(sinceCleared([said("a"), reset("r1"), said("b"), reset("r2"), said("c")]).map((m) => m.id)).toEqual(["c"]);
  });

  it("keeps everything without a reset, a summary checkpoint included", () => {
    const messages = [said("a"), { id: "s", kind: "compaction", compaction: {} }, said("b")];
    expect(sinceCleared(messages)).toEqual(messages);
  });
});
