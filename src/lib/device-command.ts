import { t } from "./i18n";
import { RUN_COMMAND_TOOL } from "../../shared/device-command";
import type { OptionCardData } from "../../shared/wire";

export function deviceCommandLine(card: Pick<OptionCardData, "tool" | "title"> | undefined, name: string): string | undefined {
  return card?.tool === RUN_COMMAND_TOOL && card.title ? t("approval.deviceCommand.line", { name, device: card.title }) : undefined;
}
