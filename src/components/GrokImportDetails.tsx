import { CalendarClock, ExternalLink, NotebookPen, Plug, Sparkles } from "../icons";

import { t } from "@/lib/i18n";
import { scheduleLabel } from "@/lib/schedule-label";
import { routineTime, type PendingTeamImport } from "@/lib/team-import";
import type { GrokReview } from "../../shared/grok-marketplace";
import type { PackageDocument } from "../../shared/package-format";

const SECTION = "mt-4 rounded-xl border border-transparent px-4 py-3 text-[13px] text-ink-secondary";

export function GrokImportDetails({ pending, grok, retimed, onTime, onOpen }: {
  pending: PendingTeamImport;
  grok: GrokReview;
  retimed: ReadonlySet<string>;
  onTime: (key: string, time: string) => void;
  onOpen: (url: string) => void;
}) {
  const routines = (pending.manifest as PackageDocument).package.routines ?? [];
  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-2 text-[13px] text-ink-secondary">
        <span>{t("grokImport.madeBy", { name: grok.creator })}</span>
        <button type="button" onClick={() => onOpen(grok.pageUrl)} className="flex items-center gap-1 text-accent hover:underline">
          {t("grokImport.marketplacePage")}<ExternalLink size={12} />
        </button>
      </div>
      <div className={SECTION}>
        <div className="flex items-center gap-1.5 font-medium text-ink"><NotebookPen size={13} />{t("grokImport.memories", { profile: grok.memories.profile, log: grok.memories.log })}</div>
        <p className="mt-1">{t("grokImport.avatarShape", { shape: grok.avatarShape })}</p>
      </div>
      {grok.startingSkill && (
        <div className={SECTION}>
          <div className="flex items-center gap-1.5 font-medium text-ink"><Sparkles size={13} />{t("grokImport.startingSkill", { skill: grok.startingSkill })}</div>
          {grok.flaggedSkills.length > 0 && <p className="mt-1">{t("grokImport.flaggedSkills", { names: grok.flaggedSkills.join(", ") })}</p>}
        </div>
      )}
      {routines.length > 0 && (
        <div className={SECTION}>
          <div className="flex items-center gap-1.5 font-medium text-ink"><CalendarClock size={13} />{t("grokImport.routines")}</div>
          <ul className="mt-2 flex flex-col gap-2">
            {routines.map((routine) => {
              const read = grok.routines.find((entry) => entry.key === routine.key);
              const noTime = read?.timing === "none" && !retimed.has(routine.key);
              return (
                <li key={routine.key} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium text-ink">{routine.name}</span>
                  <span>{noTime ? t("grokImport.noTime") : scheduleLabel(routine.schedule)}</span>
                  {read?.timing === "words" && !retimed.has(routine.key) && <span>· {t("grokImport.readFromWords")}</span>}
                  {read?.shipsDisabled && <span>· {t("grokImport.shipsDisabled")}</span>}
                  <input
                    type="time"
                    value={noTime ? "" : routineTime(pending, routine.key)}
                    onChange={(event) => event.target.value && onTime(routine.key, event.target.value)}
                    aria-label={t("grokImport.routineTime", { name: routine.name })}
                    className="rounded-lg bg-raised/80 px-2 py-1 text-[13px] text-ink focus:outline-none"
                  />
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {grok.plugins.length > 0 && (
        <div className={SECTION}>
          <div className="flex items-center gap-1.5 font-medium text-ink"><Plug size={13} />{t("grokImport.plugins", { names: grok.plugins.join(", ") })}</div>
        </div>
      )}
      {grok.toolMentions.length > 0 && (
        <div className={SECTION}>
          <div className="font-medium text-ink">{t("grokImport.tools")}</div>
          <ul className="mt-1">
            {grok.toolMentions.map((mention) => (
              <li key={`${mention.kind}-${mention.name}`}>
                {t(mention.kind === "skill" ? "grokImport.toolSkill" : "grokImport.toolMemory", { name: mention.name, tools: mention.tools.join(", ") })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
