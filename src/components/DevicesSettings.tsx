import { useEffect, useState } from "react";
import { AnimatePresence } from "motion/react";

import { t } from "@/lib/i18n";
import { friendlyError } from "@/lib/plain-error";
import { api } from "@/state/store";
import type { DevicesView, WireDevice } from "../../shared/device-link";
import { FormDialog, FormField, NavRow, NoteRow, SwitchRow } from "./ListRows";
import { SettingsGroup, SettingsRows } from "./SettingsPrimitives";
import { textFieldCls } from "./ui/GrokDialog";
import { Laptop } from "../icons";

const POLL_MS = 3_000;

function useDevices(): [DevicesView | null, (view: DevicesView) => void] {
  const [view, setView] = useState<DevicesView | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => void api<DevicesView>("/api/devices", { background: true }).then((next) => { if (live) setView(next); }, () => {});
    read();
    const timer = setInterval(read, POLL_MS);
    return () => { live = false; clearInterval(timer); };
  }, []);
  return [view, setView];
}

const statusOf = (device: WireDevice) => device.unreachablePort !== undefined ? t("settings.devices.unreachable", { port: device.unreachablePort })
  : t(device.self ? "settings.devices.thisDevice" : device.online ? "settings.devices.online" : "settings.devices.offline");

export function DevicesGroup() {
  const [view, setView] = useDevices();
  const [editing, setEditing] = useState<WireDevice | null>(null);
  const [name, setName] = useState("");
  const [alwaysOn, setAlwaysOn] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!view) return null;

  const edit = (device: WireDevice) => { setEditing(device); setName(device.name); setAlwaysOn(device.alwaysOn); setError(null); };
  async function save() {
    if (!editing || saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await api<WireDevice>(`/api/devices/${editing.id}`, { method: "PATCH", body: JSON.stringify({ name: name.trim(), alwaysOn }) });
      setView({ ...view!, devices: view!.devices.map((device) => (device.id === saved.id ? saved : device)) });
      setEditing(null);
    } catch (e) {
      setError(t("settings.devices.saveError", { error: friendlyError(e) }));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsGroup label={t("settings.devices.title")} hint={t("settings.devices.hint")} block="devices">
      <SettingsRows>
        {view.devices.map((device) => (
          <NavRow key={device.id} data-device-row={device.id} icon={Laptop} title={device.name} hint={statusOf(device)}
            value={device.alwaysOn ? t("settings.devices.alwaysOn") : undefined} disabled={!device.online} onClick={() => edit(device)} />
        ))}
        {!view.tailnet && <NoteRow>{t("settings.devices.noTailscale")}</NoteRow>}
      </SettingsRows>
      <AnimatePresence>{editing && (
        <FormDialog key="device" data-panel-modal="device" title={editing.name} busy={saving} canSave={Boolean(name.trim())}
          error={error ?? undefined} onSave={save} onClose={() => setEditing(null)}>
          <FormField label={t("settings.devices.name")}>
            <input autoFocus value={name} disabled={saving} maxLength={60} onChange={(event) => setName(event.target.value)} className={textFieldCls} />
          </FormField>
          <SwitchRow title={t("settings.devices.alwaysOn")} hint={t("settings.devices.alwaysOnHint")} checked={alwaysOn} disabled={saving} onChange={() => setAlwaysOn(!alwaysOn)} />
        </FormDialog>
      )}</AnimatePresence>
    </SettingsGroup>
  );
}
