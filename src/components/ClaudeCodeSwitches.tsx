import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { api } from "@/state/store";
import type { AppSettings, AppSettingsView } from "../../shared/app-settings";
import { Switch } from "./SettingsPrimitives";

const POLL_MS = 3_000;

function ClaudeConfigSwitch({ feature, view, saved, prefix }: {
  feature: keyof AppSettings;
  view: AppSettingsView | null;
  saved(view: AppSettingsView): void;
  prefix: "mcp.claude" | "mcp.claudeSkills" | "mcp.claudeSetup";
}) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const enabled = view?.settings[feature] === true;
  const unavailable = view?.available === false;

  const toggle = async () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      saved(await api<AppSettingsView>("/api/app-settings", { method: "PATCH", body: JSON.stringify({ [feature]: !enabled }) }));
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-4 flex items-start justify-between gap-4 rounded-2xl border border-transparent bg-card px-4 py-4 sm:px-5 in-data-[connect-apps]:mt-3 in-data-[connect-apps]:rounded-[14px] in-data-[connect-apps]:border-transparent in-data-[connect-apps]:bg-transparent in-data-[connect-apps]:px-0 in-data-[connect-apps]:py-3 in-data-[connect-apps]:sm:px-0 in-data-[settings-look=simple]:mt-0 in-data-[settings-look=simple]:min-h-12 in-data-[settings-look=simple]:items-center in-data-[settings-look=simple]:rounded-none! in-data-[settings-look=simple]:border-0! in-data-[settings-look=simple]:bg-transparent! in-data-[settings-look=simple]:px-3.5! in-data-[settings-look=simple]:py-2.5!">
      <div className="min-w-0">
        <div className="text-[14px] font-medium text-ink in-data-[settings-look=simple]:text-[13px] in-data-[settings-look=simple]:leading-[18px] in-data-[settings-look=simple]:font-normal in-data-[connect-apps]:text-[13px] in-data-[connect-apps]:leading-[18px] in-data-[connect-apps]:font-normal">{t(`${prefix}.title` as LocaleKey)}</div>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-secondary in-data-[settings-look=simple]:hidden in-data-[connect-apps]:mt-0 in-data-[connect-apps]:leading-4 in-data-[connect-apps]:text-ink/[0.56]">{t(`${prefix}.desc` as LocaleKey)}</p>
        {unavailable && <p role="status" className="mt-1 text-[12px] text-ink-secondary">{t("mcp.claude.homeUnavailable")}</p>}
        {failed && !unavailable && <p role="alert" className="mt-1 text-[12px] text-danger">{t("mcp.claude.error")}</p>}
      </div>
      <Switch
        checked={enabled}
        aria-label={t(`${prefix}.aria` as LocaleKey)}
        disabled={saving || !view || unavailable}
        onClick={() => void toggle()}
        className="mt-0.5 shrink-0 disabled:opacity-50 in-data-[settings-look=simple]:mt-0"
      />
    </div>
  );
}

export function ClaudeCodeSwitches() {
  const [view, setView] = useState<AppSettingsView | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => void api<AppSettingsView>("/api/app-settings", { background: true }).then((next) => { if (live) setView(next); }, () => {});
    read();
    const timer = setInterval(read, POLL_MS);
    return () => { live = false; clearInterval(timer); };
  }, []);
  return (
    <>
      <ClaudeConfigSwitch feature="claudeUserMcp" view={view} saved={setView} prefix="mcp.claude" />
      <ClaudeConfigSwitch feature="claudeUserSkills" view={view} saved={setView} prefix="mcp.claudeSkills" />
      <ClaudeConfigSwitch feature="claudeUserSetup" view={view} saved={setView} prefix="mcp.claudeSetup" />
    </>
  );
}
