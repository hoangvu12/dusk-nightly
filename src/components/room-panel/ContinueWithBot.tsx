import { useReactor } from "@/lib/cloud-guest";
import { appendComposerDraft } from "@/lib/drafts";
import { t } from "@/lib/i18n";
import { continueDraft } from "@/lib/room-continue";
import { useStore, type Bot, type Group } from "@/state/store";
import { ItemRow } from "../bot-panel/rows";
import { SelectPill } from "../ui/SelectPill";

const CHOOSE = "";

export function ContinueWithBotRow({ group, members }: { group: Group; members: Bot[] }) {
  const { state, dispatch } = useStore();
  const reactor = useReactor();
  const viewer = state.config?.team && reactor !== "user" ? reactor : null;
  const bots = members.filter((member) => !member.hidden);
  const options = [{ value: CHOOSE, label: t("room.panel.continueChoose"), disabled: true }, ...bots.map((bot) => ({ value: bot.id, label: bot.name }))];
  return (
    <ItemRow data-panel-row="continue-with-bot" title={t("room.panel.continueWithBot")}>
      <SelectPill
        data-panel-select="continue-with-bot"
        aria-label={t("room.panel.continueWithBot")}
        value={CHOOSE}
        options={options}
        disabled={bots.length === 0}
        onChange={(botId: string) => {
          const bot = bots.find((one) => one.id === botId);
          if (!bot) return;
          const lead = t("room.panel.continueLead", { room: group.name });
          appendComposerDraft(`bot:${bot.id}:${bot.threadId}`, continueDraft(lead, group.messages, viewer, t("room.panel.continueMe")));
          dispatch({ type: "select", id: bot.id });
        }}
      />
    </ItemRow>
  );
}
