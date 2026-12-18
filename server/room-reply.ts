import type { WireMessage as Message } from "../shared/wire.ts";
import { serverLine } from "./server-lines.ts";

export function roomTurnNarrationIds(messages: readonly Message[]): Set<string> {
  const settled = new Set<string>();
  for (const message of messages) {
    if (message.role === "bot" && message.kind === "text" && message.turnId && message.turnTerminal) settled.add(message.turnId);
  }
  const narration = new Set<string>();
  for (const message of messages) {
    if (
      message.role === "bot" &&
      message.kind === "text" &&
      message.turnId &&
      !message.turnTerminal &&
      !message.attachments?.length &&
      settled.has(message.turnId)
    ) narration.add(message.id);
  }
  return narration;
}

export function finishedWithoutSummaryLine(name: string, reasking: boolean, language?: string): string {
  return serverLine(language, reasking ? "server.rooms.finishedNoSummaryAsking" : "server.rooms.finishedNoSummary", { bot: name });
}
