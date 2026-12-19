import { PERSON_STOPPED_TURN_NAME } from "../../shared/client-cancel";
import type { Message } from "@/state/store";

export function personStoppedLastTurn(messages: readonly Message[]): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (message.role === "user") return false;
    if (message.kind === "activity" && message.tool?.name === PERSON_STOPPED_TURN_NAME) return true;
  }
  return false;
}
