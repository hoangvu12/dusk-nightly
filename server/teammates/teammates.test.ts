import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError } from "../device-link/route.ts";
import type { BotRecord } from "../store.ts";
import { createTeammates, type Teammate, type TeammatesDeps } from "./teammates.ts";

const LAST_SEEN = "2026-12-18T10:00:00Z";
const archivist = { id: "archivist", name: "Archivist", owner: "device-b-id", device: "device-b", online: false } as Teammate;
const planner = { id: "planner", name: "Planner" } as BotRecord;

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "dusk-teammates-"));
  vi.useFakeTimers({ now: Date.parse("2026-12-18T10:05:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dataDir, { recursive: true, force: true });
});

function teammates(stateAnswer: () => Promise<unknown>) {
  const link = {
    name: "device-a",
    handle: () => {},
    devices: () => [{ id: "device-b-id", name: "device-b", online: false, lastSeenAt: LAST_SEEN, alwaysOn: false, self: false }],
    call: async (_device: string, route: { name: string }) => (route.name === "teammate-state" ? stateAnswer() : {}),
  } as unknown as DeviceLink;
  return createTeammates({ dataDir, link, rows: () => [], store: { onChange: () => () => {} } } as unknown as TeammatesDeps);
}

describe("work on another Device whose Device stops answering", () => {
  it("is recorded unreachable after repeated failed checks, with when it was last heard and when the Device was last seen", async () => {
    const work = teammates(() => Promise.reject(new DeviceLinkError(504, "device-b is offline.")));
    const stop = new AbortController();
    const ran = work.run(archivist, { id: "node-1", threadId: "thread-1" }, planner, "planner-thread", "Rebuild the index.", { kind: "user" } as never, stop.signal);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(work.unreachable(archivist, "node-1")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(work.unreachable(archivist, "node-1")).toBe("last heard 2026-12-18T10:05:00Z, just now; device-b is offline (last seen 2026-12-18T10:00:00Z, 5 min ago).");

    stop.abort();
    await expect(ran).resolves.toEqual({ ok: false, text: "Coordinated work was stopped" });
  });
});
