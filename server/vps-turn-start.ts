import { vpsStartsForTurn } from "./vps-computer.ts";

export function vpsTurnStartPlan(input: {
  wants: "cloud" | "vm" | "local" | "off" | undefined;
  autoStart: boolean;
  autoStartVps?: boolean;
  automationSource?: string;
  canSelect: boolean;
  /** the person chose this computer (Works on, their own pin, a routine), rather than Auto or the bot's own earlier pick */
  chosen?: boolean;
  computerSelectionContinuation?: boolean;
}): "start" | "chosen" | "lazy" | "wakes-on-call" | "inspect" {
  if (!input.autoStart || !vpsStartsForTurn(input)) return "inspect";
  if (input.computerSelectionContinuation) return "start";
  const onAuto = input.wants === undefined || (input.wants === "cloud" && !input.chosen);
  if (!onAuto) return "chosen";
  return input.canSelect && !input.automationSource ? "lazy" : "wakes-on-call";
}

export const LAZY_VPS_NOTE = " This bot's own VPS computer is asleep and starts on demand. Keep ordinary conversation computer-free. When the task needs files on that computer, desktop actions, or browsing your connected tools and built-in browser cannot do, call select_computer with surface=cloud yourself; it wakes the computer and continues this request.";

/** The computer's tools are mounted and nothing has contacted it: the first call wakes it, so the bot never has to switch or wait for another turn. */
export const WAKES_ON_CALL_VPS_NOTE = " This bot's own VPS computer's tools are mounted, and the computer is contacted only when you call one: the first call wakes it if it is asleep and waits until it is ready, which can take a few seconds. Keep ordinary conversation computer-free, and use your connected tools for what they can do; when the task needs the screen or a command there, call those tools directly in this turn. Do not call select_computer for it, and do not tell the person the computer is unavailable or that you will continue later.";
