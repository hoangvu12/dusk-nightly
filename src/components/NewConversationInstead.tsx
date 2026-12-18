import { CloudOff, Eye } from "../icons";

import { t } from "@/lib/i18n";
import type { Bot } from "@/state/store";
import { AskToChat } from "./bot-access/AskToChat";

/** In place of the composer where this person may not write: a Cloud guest in someone else's conversation, or a team
 * bot they can only view. */
export function NewConversationInstead({ bot, room = false, onNew }: { bot?: Pick<Bot, "id" | "name" | "yourAccess" | "createdBy" | "reportsTo" | "defaultBot">; room?: boolean; onNew: () => void }) {
  if (bot?.yourAccess === "view") {
    return (
      <div className="pointer-events-auto mx-5 mb-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-2 py-2" data-testid="view-only-composer">
        <Eye size={16} aria-hidden="true" className="shrink-0 text-ink-secondary" />
        <p className="min-w-0 text-[13px] text-ink-secondary">{t(room ? "botAccess.viewOnlyRoom" : "botAccess.viewOnly", { bot: bot.name })}</p>
        <AskToChat bot={bot} />
      </div>
    );
  }
  return (
    <div className="pointer-events-auto mx-5 mb-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-2 py-2" data-testid="cloud-guest-composer">
      <p className="text-[13px] text-ink-secondary">{t("chat.cloudGuest.notYours")}</p>
      <button type="button" onClick={onNew} className="shrink-0 rounded-full bg-ink px-3 py-1 text-[13px] font-medium text-app">
        {t("chat.cloudGuest.newConversation")}
      </button>
    </div>
  );
}

export function DeviceOfflineInstead({ name }: { name: string }) {
  return (
    <div role="status" data-device-offline-composer="" className="pointer-events-auto relative mx-5 mb-4 flex items-center justify-center gap-2 py-2">
      <CloudOff size={16} aria-hidden="true" className="shrink-0 text-ink-secondary" />
      <p className="min-w-0 text-[13px] text-ink-secondary">{t("chat.deviceOffline", { name })}</p>
    </div>
  );
}
