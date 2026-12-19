import { z } from "zod";

export const replaySettings = {
  /** Also tell a session rebuilt from an inline replay which tools already ran, one line per call. Off unless true; DUSK_REPLAY_TOOL_HISTORY=1 or 0 overrides. */
  replayToolHistory: z.boolean().optional(),
};

export function replayToolHistoryEnabled(
  settings: { replayToolHistory?: boolean } | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const override = env.DUSK_REPLAY_TOOL_HISTORY?.trim();
  if (override === "1") return true;
  if (override === "0") return false;
  return settings?.replayToolHistory === true;
}
