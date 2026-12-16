import { describe, expect, it } from "vitest";

import { isValidSshAlias } from "./config.ts";
import { vpsAliasesInPlay, vpsSshAliasForBot } from "./vps-hosts.ts";

const E2B = "dusk-e2b-0123456789ab";
const BOX = "dusk-computer-ba9876543210";

describe("hosts for bots on an E2B computer", () => {
  it("gives each bot on E2B its own SSH host, and leaves an SSH box shared", () => {
    const one = vpsSshAliasForBot({}, { id: "bot-one", vpsAlias: E2B });
    const two = vpsSshAliasForBot({}, { id: "bot-two", vpsAlias: E2B });
    expect(one).not.toBe(two);
    expect(one).toBe(vpsSshAliasForBot({}, { id: "bot-one", vpsAlias: E2B }));
    expect(isValidSshAlias(one) && isValidSshAlias(two)).toBe(true);
    expect(vpsSshAliasForBot({}, { id: "x".repeat(128), vpsAlias: E2B })).toMatch(/^dusk-e2b-0123456789ab-[0-9a-f]{12}$/);
    expect(vpsSshAliasForBot({}, { id: "bot-one", vpsAlias: BOX })).toBe(BOX);
  });

  it("does not list E2B among the hosts whose Desktops are scanned", () => {
    expect(vpsAliasesInPlay({}, [{ vpsAlias: E2B }, { vpsAlias: BOX }])).toEqual([BOX]);
  });
});
