import { t } from "@/lib/i18n";
import type { ManagedSkill } from "../bot-settings/SkillsSection";

export function skillRowHint(skill: ManagedSkill): string {
  if (skill.engineWide) return t("skills.origin.nativeHint");
  return !skill.enabled && skill.warnings.length ? t("botPanel.skills.heldBack") : skill.description || skill.source;
}
