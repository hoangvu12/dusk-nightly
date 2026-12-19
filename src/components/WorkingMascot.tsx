import { MASCOT_INK, type MausColor } from "@/lib/mascot";
import type { WorkingMood } from "@/lib/working-mood";
import { mascotFaceInk, type MascotFaceColor } from "../../shared/bot-avatar";
import type { MarkState } from "./mascot-engine";
import { DuskMark } from "./mascot-view";

type WorkingBot = { id?: string; color: MausColor; look?: string | null; mascotFaceColor?: MascotFaceColor | null };

export const MOOD_STATE: Record<WorkingMood, MarkState> = {
  thinking: "thinking",
  reading: "reading",
  writing: "writing",
  replying: "streaming",
  running: "running",
  searching: "searching",
  browsing: "searching",
  waiting: "waiting",
  error: "sad",
  done: "happy",
};

export function WorkingMascot({ bot, size, mood, className }: { bot: WorkingBot; size: number; mood?: WorkingMood; className?: string }) {
  return (
    <DuskMark
      look={bot.look}
      colour={MASCOT_INK[bot.color] ?? MASCOT_INK.green}
      eyes={mascotFaceInk(bot.mascotFaceColor) ?? undefined}
      state={mood ? MOOD_STATE[mood] : "working"}
      size={size}
      className={className}
    />
  );
}
