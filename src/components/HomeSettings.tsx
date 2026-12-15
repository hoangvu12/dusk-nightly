import { useEffect, useState } from "react";

import { t } from "@/lib/i18n";
import { friendlyError } from "@/lib/plain-error";
import { api } from "@/state/store";
import type { HomeView } from "../../shared/home";
import { NoteRow, SelectRow } from "./ListRows";
import { SettingsGroup, SettingsRows } from "./SettingsPrimitives";

const POLL_MS = 3_000;
const NONE = "none";

export function HomeGroup() {
  const [view, setView] = useState<HomeView | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => void api<HomeView>("/api/home", { background: true }).then((next) => { if (live) setView(next); }, () => {});
    read();
    const timer = setInterval(read, POLL_MS);
    return () => { live = false; clearInterval(timer); };
  }, []);
  if (!view || view.devices.length < 2) return null;

  const homeName = view.devices.find((device) => device.id === view.home)?.name;
  async function pick(home: string) {
    if (home === NONE || saving) return;
    setSaving(true);
    setError(null);
    try {
      setView(await api<HomeView>("/api/home", { method: "PUT", body: JSON.stringify({ home }) }));
    } catch (e) {
      setError(t("settings.home.saveError", { error: friendlyError(e) }));
    } finally {
      setSaving(false);
    }
  }

  const options = [
    ...(view.home ? [] : [{ value: NONE, label: t("settings.home.none"), disabled: true }]),
    ...view.devices.map((device) => ({ value: device.id, label: device.name, disabled: !device.online })),
  ];
  return (
    <SettingsGroup label={t("settings.home.title")} hint={t("settings.home.hint")} block="home">
      <SettingsRows>
        <SelectRow data-panel-row="home" title={t("settings.home.device")} value={view.home ?? NONE} options={options} disabled={saving} onChange={(home) => void pick(home)} />
        {view.home && !view.reachable && <NoteRow tone="warn">{t("settings.home.unreachable", { name: homeName ?? t("settings.home.unknown") })}</NoteRow>}
        {error && <NoteRow tone="danger">{error}</NoteRow>}
      </SettingsRows>
    </SettingsGroup>
  );
}
