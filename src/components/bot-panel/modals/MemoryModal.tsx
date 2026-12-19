import { t } from "@/lib/i18n";
import type { Bot } from "@/state/store";
import type { useBotSettingsDerived } from "../../bot-settings/useBotSettingsDerived";
import { Card, SheetPane, SwitchRow } from "../../ListRows";
import { MemoryLibrary } from "../MemoryLibrary";
import { useMemoryLibrary } from "../use-memory-library";

export function MemoryModal({ bot, derived }: { bot: Bot; derived: ReturnType<typeof useBotSettingsDerived> }) {
  const library = useMemoryLibrary(bot);
  const { memoryOn } = library;
  return (
    <SheetPane data-panel-modal="memory" title={t("botPanel.memoryRow")}>
      <Card data-sheet-group="memory-switch">
        <SwitchRow
          title={t("botPanel.ui.memoryEnable")}
          hint={memoryOn ? t("botPanel.sheet.memoryOn") : t("botPanel.sheet.off")}
          checked={memoryOn}
          disabled={Boolean(bot.busy) || bot.yourAccess === "view"}
          onChange={() => derived.patch({ memoryEnabled: !memoryOn })}
        />
      </Card>
      {memoryOn && <MemoryLibrary bot={bot} library={library} />}
    </SheetPane>
  );
}
