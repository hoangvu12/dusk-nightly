import { isTerminal } from "./runtime/tree.ts";
import type { Assignment } from "./runtime/types.ts";

export const WAIT_MS = 45_000;
const POLL_MS = 500;

export const ALL_DELIVERED = "Every teammate finished: each result is in results, and nothing more comes back for them.";
export const WAIT_IN_ROOM = "Nothing was sent: mode \"wait\" cannot work here, because teammates in this room take their turn after yours ends. Send it again without mode.";

export interface HelpersWait {
  finished: boolean;
  timedOut: boolean;
  rows: Assignment[];
}

export async function waitForHelpers(ids: readonly string[], read: (id: string) => Assignment | undefined): Promise<HelpersWait> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const rows = ids.flatMap(id => read(id) ?? []);
    const finished = rows.every(isTerminal);
    if (finished || rows.some(row => row.status === "needs_input")) return { finished, timedOut: false, rows };
    if (Date.now() >= deadline) return { finished: false, timedOut: true, rows };
    await new Promise(wake => setTimeout(wake, POLL_MS));
  }
}
