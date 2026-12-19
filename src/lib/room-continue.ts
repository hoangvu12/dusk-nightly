import { otherSpeaker } from "./own-profile";
import { optimisticMessageId } from "@/state/optimistic-send";
import type { Message } from "@/state/store";

export const CONTINUE_ENTRIES = 8;
export const CONTINUE_CLIP = 1_200;

function eligible(message: Message): boolean {
  if (message.kind !== "text" || !message.text?.trim() || message.attachments?.length || message.queued) return false;
  if (message.sendId && message.id === optimisticMessageId(message.sendId)) return false;
  return message.role === "user" || Boolean(message.from);
}

function clipped(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > CONTINUE_CLIP ? `${trimmed.slice(0, CONTINUE_CLIP)}…` : trimmed;
}

export function continueDraft(lead: string, messages: readonly Message[], viewer: string | null, me: string): string {
  const lines = messages.filter(eligible).slice(-CONTINUE_ENTRIES).map((message) => {
    const speaker = message.role === "bot" ? message.from!.name : otherSpeaker(message, viewer) ?? me;
    return `${speaker}: ${clipped(message.text!)}`;
  });
  return `${[lead, ...lines].join("\n")}\n\n`;
}
