import { useState } from "react";
import { AnimatePresence } from "motion/react";

import { useComputers } from "@/lib/computers";
import { t } from "@/lib/i18n";
import { friendlyError } from "@/lib/plain-error";
import { api } from "@/state/store";
import type { ComputersView, NewComputer, WireComputer } from "../../shared/computers";
import { FormDialog, FormField, NavRow, NoteRow } from "./ListRows";
import { SettingsGroup, SettingsRows } from "./SettingsPrimitives";
import { textAreaCls, textFieldCls } from "./ui/GrokDialog";

const POLL_MS = 3_000;
const EMPTY: NewComputer = { kind: "ssh", name: "", address: "", secret: "" };
const EMPTY_E2B: NewComputer = { kind: "e2b", name: "E2B", address: "", secret: "" };

export function ComputersGroup() {
  const [computers, setComputers] = useComputers(POLL_MS);
  const [adding, setAdding] = useState<NewComputer | null>(null);
  const [removing, setRemoving] = useState<WireComputer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!computers) return null;

  const open = (next: { adding?: NewComputer; removing?: WireComputer }) => { setAdding(next.adding ?? null); setRemoving(next.removing ?? null); setError(null); };
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      open({});
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  const add = () => run(async () => {
    const { computer } = await api<{ computer: WireComputer }>("/api/computers", { method: "POST", body: JSON.stringify(adding) });
    setComputers([...computers, computer]);
  });
  const remove = () => run(async () => {
    setComputers((await api<ComputersView>(`/api/computers/${removing!.id}`, { method: "DELETE" })).computers);
  });
  const field = (key: keyof NewComputer) => ({
    value: adding?.[key] ?? "", disabled: busy, className: textFieldCls,
    onChange: (event: { target: { value: string } }) => setAdding({ ...(adding ?? EMPTY), [key]: event.target.value }),
  });

  return (
    <SettingsGroup label={t("settings.computers.title")} hint={t("settings.computers.hint")} block="computers">
      <SettingsRows>
        {computers.map((computer) => (
          <NavRow key={computer.id} data-computer-row={computer.id} pixel="laptop" title={computer.name} hint={computer.address}
            value={t("settings.computers.remove")} onClick={() => open({ removing: computer })} />
        ))}
        {!computers.length && <NoteRow>{t("settings.computers.empty")}</NoteRow>}
        <NavRow data-panel-action="add-computer" title={t("settings.computers.add")} onClick={() => open({ adding: EMPTY })} />
        <NavRow data-panel-action="add-e2b" title={t("settings.computers.addE2b")} hint={t("settings.computers.e2bHint")} onClick={() => open({ adding: EMPTY_E2B })} />
      </SettingsRows>
      <AnimatePresence>
        {adding?.kind === "e2b" && (
          <FormDialog key="add-e2b" data-panel-modal="add-e2b" title={t("settings.computers.addE2b")} description={t("settings.computers.e2bAddHint")}
            saveLabel={t("settings.computers.save")} busy={busy} error={error ?? undefined}
            canSave={Boolean(adding.name.trim() && adding.secret.trim())} onSave={add} onClose={() => open({})}>
            <FormField label={t("settings.computers.name")}><input autoFocus maxLength={60} {...field("name")} /></FormField>
            <FormField label={t("settings.computers.e2bKey")}><input type="password" spellCheck={false} autoComplete="off" placeholder="e2b_…" {...field("secret")} /></FormField>
          </FormDialog>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {adding && adding.kind !== "e2b" && (
          <FormDialog key="add" data-panel-modal="add-computer" title={t("settings.computers.add")} description={t("settings.computers.addHint")}
            saveLabel={t("settings.computers.save")} busy={busy} error={error ?? undefined}
            canSave={Boolean(adding.name.trim() && adding.address.trim() && adding.secret.trim())} onSave={add} onClose={() => open({})}>
            <FormField label={t("settings.computers.name")}><input autoFocus maxLength={60} {...field("name")} /></FormField>
            <FormField label={t("settings.computers.address")}><input placeholder="ubuntu@203.0.113.7:22" spellCheck={false} {...field("address")} /></FormField>
            <FormField label={t("settings.computers.key")}>
              <textarea rows={5} spellCheck={false} autoComplete="off" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" {...field("secret")} className={`${textAreaCls} font-mono text-[12px]`} />
            </FormField>
          </FormDialog>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {removing && (
          <FormDialog key="remove" data-panel-modal="remove-computer" title={t("settings.computers.removeTitle", { name: removing.name })}
            description={t(removing.kind === "e2b" ? "settings.computers.removeE2bHint" : "settings.computers.removeHint")} saveLabel={t("settings.computers.remove")} busy={busy} error={error ?? undefined}
            onSave={remove} onClose={() => open({})}>
            {null}
          </FormDialog>
        )}
      </AnimatePresence>
    </SettingsGroup>
  );
}
