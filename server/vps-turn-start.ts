import { vpsStartsForTurn } from "./vps-computer.ts";

export function vpsTurnStartPlan(input: {
  wants: "cloud" | "vm" | "local" | "off" | undefined;
  autoStart: boolean;
  autoStartVps?: boolean;
  automationSource?: string;
  computerSelectionContinuation?: boolean;
}): "start-now" | "wakes-on-call" | "check-running" {
  if (!input.autoStart || !vpsStartsForTurn(input)) return "check-running";
  return input.computerSelectionContinuation ? "start-now" : "wakes-on-call";
}

export const WAKES_ON_CALL_VPS_NOTE = " This bot's own VPS computer's tools are mounted, and the computer is contacted only when you call one: the first call wakes it if it is asleep and waits until it is ready, which can take a few seconds. Keep ordinary conversation computer-free, and use your connected tools for what they can do; when the task needs the screen or a command there, call those tools directly in this turn. Do not call select_computer for it, and do not tell the person the computer is unavailable or that you will continue later.";
