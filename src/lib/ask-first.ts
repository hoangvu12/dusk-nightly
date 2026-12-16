import { t } from "./i18n";
import { APP_SETTINGS_TITLE, DEVICE_THREAD_CARD, DUSK_ACTION_CARD, DUSK_SETTINGS_CARD, RUN_COMMAND_TOOL } from "../../shared/ask-first";
import { lowerFirst } from "./lower-first";
import type { OptionCardData } from "../../shared/wire";

export function askFirstLine(card: Pick<OptionCardData, "tool" | "title"> | undefined, name: string): string | undefined {
  if (!card?.title) return undefined;
  if (card.tool === RUN_COMMAND_TOOL) return t("approval.deviceCommand.line", { name, device: card.title });
  if (card.tool === DEVICE_THREAD_CARD) return t("approval.deviceThread.line", { name, device: card.title });
  if (card.tool === DUSK_ACTION_CARD) return t("approval.duskAction.line", { name, action: lowerFirst(card.title) });
  if (card.tool !== DUSK_SETTINGS_CARD) return undefined;
  return card.title === APP_SETTINGS_TITLE ? t("approval.duskSettings.app", { name }) : t("approval.duskSettings.bot", { name, bot: card.title });
}
