import { parseChatCommand } from "../../shared/chat-commands";
import { askConfirm } from "@/components/ConfirmDialog";
import type { ComposerSlashCommand } from "./composer-commands";
import { t } from "./i18n";
import { friendlyError } from "./plain-error";
import { api } from "@/state/store";

export function chatCommandRows(room = false): ComposerSlashCommand[] {
  return [room
    ? { kind: "command", id: "new", label: "/new", description: t("composer.command.newRoomDesc") }
    : { kind: "command", id: "clear", label: "/clear", description: t("composer.command.clearDesc") }];
}

type Dispatch = (action: { type: "newGroupTask"; groupId: string } | { type: "error"; message: string }) => void;
/** A bot's chat (`botId`) or a room's (`groupId`). */
export type ChatTarget = { botId: string; groupId?: undefined } | { groupId: string; botId?: undefined };

export async function resetConversation(botId: string, threadId: string, dispatch: Dispatch): Promise<void> {
  if (!await askConfirm({ title: t("chat.reset.title"), body: t("chat.reset.body"), confirmLabel: t("chat.reset.confirm") })) return;
  try {
    await api(`/api/bots/${botId}/clear`, { method: "POST", body: JSON.stringify({ threadId }) });
  } catch (cause) {
    dispatch({ type: "error", message: friendlyError(cause) });
  }
}

export function startChatOver(target: ChatTarget, threadId: string, dispatch: Dispatch, clear: () => void): void {
  clear();
  if (target.groupId) dispatch({ type: "newGroupTask", groupId: target.groupId });
  else void resetConversation(target.botId!, threadId, dispatch);
}

export function ranAsChatCommand(input: { text: string; target: ChatTarget; threadId: string; dispatch: Dispatch; clear(): void }): boolean {
  if (!parseChatCommand(input.text)) return false;
  startChatOver(input.target, input.threadId, input.dispatch, input.clear);
  return true;
}
