import { pacedMs } from "./motion-speed";

/** How the chat's working line comes and goes. "shipped" keeps TurnPresence's own entry and the opacity pulse; the
 * others style the line by `data-working-line`. */
export const WORKING_LINE_PICKS = ["restore", "drift", "ponder", "rock", "ellipsis"] as const;
export type WorkingLineVariant = (typeof WORKING_LINE_PICKS)[number];
export type WorkingLinePick = "shipped" | WorkingLineVariant | "glance";

export const WORKING_LINE: WorkingLinePick = "glance";

/** How a version's line comes and goes, and what carries its thinking besides the mascot. */
export type LineSpec = {
  /** the line leaving once the reply takes its place, in ms */
  exitMs: number;
  /** three dots rising over the mascot's head while it thinks */
  thoughtDots: boolean;
  /** an ellipsis after the words that fills in dot by dot */
  ellipsis: boolean;
};

const SHIPPED_EXIT_MS = pacedMs(140);

export const LINE_SPECS: Record<WorkingLinePick, LineSpec> = {
  shipped: { exitMs: SHIPPED_EXIT_MS, thoughtDots: false, ellipsis: false },
  restore: { exitMs: pacedMs(200), thoughtDots: false, ellipsis: false },
  drift: { exitMs: pacedMs(240), thoughtDots: false, ellipsis: false },
  ponder: { exitMs: pacedMs(200), thoughtDots: true, ellipsis: false },
  rock: { exitMs: pacedMs(200), thoughtDots: false, ellipsis: false },
  glance: { exitMs: pacedMs(200), thoughtDots: false, ellipsis: false },
  ellipsis: { exitMs: pacedMs(240), thoughtDots: false, ellipsis: true },
};
