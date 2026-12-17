import { describe, expect, it } from "vitest";
import { computerLikely, lastTurnUsedComputer, rememberComputerTurn, takeComputerLikely, type ComputerLikelyInput } from "./computer-likely.ts";

const input: ComputerLikelyInput = { place: "auto", ownComputer: true, enabled: true, personMessage: "hello", history: [] };
const row = (id: string, turnId: string, tool?: string) => ({ id, turnId, role: "bot" as const, kind: "activity" as const, ...(tool ? { tool: { name: tool } } : {}) });

describe("computer likely", () => {
  it.each(["computer", "desktop", "screen", "screenshot"])("expects the computer for %s", (keyword) => {
    expect(computerLikely({ ...input, personMessage: `Please ${keyword.toUpperCase()} now` })).toBe(true);
  });

  it.each(["open the app in a new tab", "download the report", "check the website", "use a signed-in browser", "screening table"])("does not expect it for everyday words: %s", (personMessage) => {
    expect(computerLikely({ ...input, personMessage })).toBe(false);
  });

  it("does not expect it for other places, shared computers or disabled lifecycle", () => {
    for (const override of [{ place: "local" as const }, { place: "vm" as const }, { place: "off" as const }, { ownComputer: false }, { enabled: false }]) {
      expect(computerLikely({ ...input, ...override, personMessage: "take a screenshot" })).toBe(false);
    }
  });

  it("uses only the previous turn, including computer shell tools and persisted history", () => {
    const history = [row("1", "old", "mcp__computer__click"), row("2", "last", "computer_computer_exec"), row("3", "last")];
    expect(lastTurnUsedComputer(history)).toBe(true);
    expect(computerLikely({ ...input, place: "cloud", history })).toBe(true);
    expect(lastTurnUsedComputer([...history, row("4", "new", "mcp__browser__navigate")])).toBe(false);
    expect(lastTurnUsedComputer([...history, row("4", "new", "Read")])).toBe(false);
    expect(lastTurnUsedComputer([...history, { id: "now", role: "user", kind: "text" }], "now")).toBe(true);
  });

  it("remembers the bot's last turn across threads and clears an older computer hint", () => {
    const botId = "cross-thread-fixture";
    rememberComputerTurn(botId, [row("other-thread", "other-turn", "mcp__computer__click")], "other-turn");
    expect(computerLikely({ ...input, botId })).toBe(true);
    rememberComputerTurn(botId, [row("text-only", "newer-turn")], "newer-turn");
    expect(computerLikely({ ...input, botId, history: [row("old-thread", "old-turn", "click")] })).toBe(false);
  });

  it("tells the turn being set up, once, whether its bot will likely use the computer", () => {
    computerLikely({ ...input, botId: "likely", personMessage: "take a screenshot of dusk.bot" });
    computerLikely({ ...input, botId: "unlikely", personMessage: "what is 2 + 2" });
    expect([takeComputerLikely("likely"), takeComputerLikely("likely"), takeComputerLikely("unlikely"), takeComputerLikely("never")]).toEqual([true, false, false, false]);
  });
});
