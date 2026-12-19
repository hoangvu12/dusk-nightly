import { describe, expect, it } from "vitest";

import { parseConfigPatch, parseStoredConfig } from "./config.ts";
import { roomSessionsEnabled } from "./room-context-settings.ts";

describe("room context settings", () => {
  it("keeps room sessions off unless the file switches them on", () => {
    expect(roomSessionsEnabled(undefined, {})).toBe(false);
    expect(roomSessionsEnabled({}, {})).toBe(false);
    expect(roomSessionsEnabled({ roomSessions: false }, {})).toBe(false);
    expect(roomSessionsEnabled({ roomSessions: true }, {})).toBe(true);
  });

  it("lets DUSK_ROOM_SESSIONS win over the file when it is 1 or 0, and only then", () => {
    expect(roomSessionsEnabled(undefined, { DUSK_ROOM_SESSIONS: "1" })).toBe(true);
    expect(roomSessionsEnabled({ roomSessions: false }, { DUSK_ROOM_SESSIONS: "1" })).toBe(true);
    expect(roomSessionsEnabled({ roomSessions: true }, { DUSK_ROOM_SESSIONS: "0" })).toBe(false);
    expect(roomSessionsEnabled({ roomSessions: true }, { DUSK_ROOM_SESSIONS: " 0 " })).toBe(false);
    for (const other of ["", "true", "yes", "2", "on"]) {
      expect(roomSessionsEnabled({ roomSessions: true }, { DUSK_ROOM_SESSIONS: other })).toBe(true);
      expect(roomSessionsEnabled({ roomSessions: false }, { DUSK_ROOM_SESSIONS: other })).toBe(false);
      expect(roomSessionsEnabled(undefined, { DUSK_ROOM_SESSIONS: other })).toBe(false);
    }
  });

  it("is part of config.json's context group, stored and patched", () => {
    expect(parseStoredConfig({ context: { roomSessions: true } })).toEqual({ context: { roomSessions: true } });
    expect(parseConfigPatch({ context: { roomSessions: false } })).toEqual({ context: { roomSessions: false } });
    expect(() => parseConfigPatch({ context: { roomSessions: "yes" } })).toThrow();
  });
});
