import { useEffect, useState } from "react";
import { AnimatePresence } from "motion/react";

import { t } from "@/lib/i18n";
import { friendlyError } from "@/lib/plain-error";
import { api, useStore, type Bot } from "@/state/store";
import type { DevicesView, WireDevice } from "../../shared/device-link";
import type { HomeView } from "../../shared/home";
import { FormDialog, FormField, NoteRow, SelectRow, SwitchRow } from "./ListRows";
import { SettingsGroup, SIMPLE_CARD } from "./SettingsPrimitives";
import { textAreaCls } from "./ui/GrokDialog";

const NEW_DEVICE_THREAD_EVENT = "dusk:new-device-thread";

function useDevices(path: string): WireDevice[] {
  const [devices, setDevices] = useState<WireDevice[]>([]);
  useEffect(() => {
    let live = true;
    void api<Pick<DevicesView, "devices">>(path).then((view) => { if (live) setDevices(view.devices); }, () => {});
    return () => { live = false; };
  }, [path]);
  return devices;
}

function useHome(): string | null {
  const [home, setHome] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void api<HomeView>("/api/home").then((view) => { if (live) setHome(view.home); }, () => {});
    return () => { live = false; };
  }, []);
  return home;
}

const notOnline = (device: WireDevice) => device.unreachablePort === undefined ? t("deviceMenu.offline", { name: device.name })
  : t("deviceMenu.unreachable", { name: device.name, port: device.unreachablePort });

function DeviceRow({ devices, value, disabled, onChange }: { devices: WireDevice[]; value: string; disabled?: boolean; onChange: (deviceId: string) => void }) {
  return <SelectRow data-panel-row="device" title={t("deviceMenu.runsOn")} value={value} disabled={disabled} onChange={onChange}
    options={devices.map((device) => ({ value: device.id, label: device.name, disabled: !device.online, ...(device.online ? {} : { title: notOnline(device) }) }))} />;
}

export function NewBotDevice({ device, disabled, onChange }: { device: string | undefined; disabled: boolean; onChange: (deviceId: string | undefined) => void }) {
  const devices = useDevices("/api/devices");
  const homeId = useHome();
  const home = devices.find((one) => one.id === homeId);
  const here = devices.find((one) => one.self);
  if (!here || devices.length < 2) return null;

  const pick = (deviceId: string) => onChange(deviceId === here.id ? undefined : deviceId);
  const onHome = device === home?.id;
  return (
    <SettingsGroup label={t("deviceMenu.device")} block="device">
      <div className={SIMPLE_CARD}>
        <DeviceRow devices={devices} value={device ?? here.id} disabled={disabled} onChange={pick} />
        {home && !home.self && (
          <SwitchRow data-panel-row="always-on" title={t("deviceMenu.alwaysOn")} checked={onHome} disabled={disabled || !home.online} onChange={() => pick(onHome ? here.id : home.id)}
            hint={home.online ? t("deviceMenu.alwaysOnHint", { name: home.name }) : notOnline(home)} />
        )}
      </div>
    </SettingsGroup>
  );
}

export function useNewDeviceThread(): ((botId: string) => void) | null {
  const devices = useDevices("/api/devices");
  return devices.length < 2 ? null : (botId) => window.dispatchEvent(new CustomEvent(NEW_DEVICE_THREAD_EVENT, { detail: botId }));
}

export function NewDeviceThreadDialog() {
  const { state } = useStore();
  const [botId, setBotId] = useState<string | null>(null);
  useEffect(() => {
    const open = (event: Event) => setBotId((event as CustomEvent<string>).detail);
    window.addEventListener(NEW_DEVICE_THREAD_EVENT, open);
    return () => window.removeEventListener(NEW_DEVICE_THREAD_EVENT, open);
  }, []);
  const bot = state.bots.find((one) => one.id === botId);
  return <AnimatePresence>{bot && <NewDeviceThreadForm key={bot.id} bot={bot} onClose={() => setBotId(null)} />}</AnimatePresence>;
}

function NewDeviceThreadForm({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const { dispatch } = useStore();
  const devices = useDevices(`/api/bots/${bot.id}/devices`);
  const own = devices.find((one) => one.self);
  const [picked, setPicked] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const device = devices.find((one) => one.id === picked) ?? own;
  const elsewhere = device !== own;

  async function start() {
    if (!elsewhere) {
      dispatch({ type: "newTask", botId: bot.id });
      onClose();
      return;
    }
    setStarting(true);
    setError(null);
    try {
      await api(`/api/bots/${bot.id}/device-threads`, { method: "POST", body: JSON.stringify({ device: device!.id, threadId: bot.threadId, message }) });
      dispatch({ type: "notice", notice: { kind: "note", botName: null, text: t("deviceMenu.started", { device: device!.name, name: bot.name }) } });
      onClose();
    } catch (cause) {
      setError(friendlyError(cause));
      setStarting(false);
    }
  }

  return (
    <FormDialog data-panel-modal="device-thread" title={t("deviceMenu.newThreadTitle", { name: bot.name })} saveLabel={t("deviceMenu.start")} busy={starting}
      canSave={Boolean(device) && (!elsewhere || Boolean(message.trim()))} error={error ?? undefined} onSave={start} onClose={onClose}>
      {device && <DeviceRow devices={devices} value={device.id} disabled={starting} onChange={setPicked} />}
      {elsewhere && (
        <>
          <FormField label={t("deviceMenu.message")}>
            <textarea autoFocus rows={4} value={message} disabled={starting} maxLength={100_000} onChange={(event) => setMessage(event.target.value)} className={textAreaCls} />
          </FormField>
          <NoteRow>{t("deviceMenu.elsewhereNote", { device: device!.name, name: bot.name })}</NoteRow>
        </>
      )}
    </FormDialog>
  );
}
