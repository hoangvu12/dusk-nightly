import { z } from "zod";

export const roomContextSettings = {
  /** Send a Claude Code room member whose session already holds the room only the lines it has not seen. Off unless true. */
  roomSessions: z.boolean().optional(),
};

/** DUSK_ROOM_SESSIONS "1" or "0" overrides `context.roomSessions`; any other value leaves the file to decide. */
export function roomSessionsEnabled(
  settings: { roomSessions?: boolean } | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const override = env.DUSK_ROOM_SESSIONS?.trim();
  if (override === "1") return true;
  if (override === "0") return false;
  return settings?.roomSessions === true;
}
