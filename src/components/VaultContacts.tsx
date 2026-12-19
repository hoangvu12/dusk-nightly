import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { friendlyError } from "@/lib/plain-error";
import type { LocaleKey } from "@/locales";
import { api, ApiError } from "@/state/store";
import {
  CONTACT_NAME_MAX, CONTACT_VALUE_MAX, CONTACT_VALUES_MAX, type ContactField, type ContactInput, type VaultContact,
} from "../../shared/vault-contacts";
import { askConfirm } from "./ConfirmDialog";
import { Card, FormDialog, FormField, LabelAction, NavRow, NoteRow } from "./ListRows";
import { mdSecondaryCls, RowIconButton, textFieldCls } from "./ui/GrokDialog";

const CONTACTS = "/api/vault/contacts";

const LIST_OF: Record<ContactField, "emails" | "phones" | "addresses"> = { email: "emails", phone: "phones", address: "addresses" };

const FIELD_WORDS: Record<ContactField, Record<"label" | "add" | "one" | "many" | "remove", LocaleKey>> = {
  email: { label: "settings.vault.contacts.emails", add: "settings.vault.contacts.addEmail", one: "settings.vault.contacts.oneEmail", many: "settings.vault.contacts.emailCount", remove: "settings.vault.contacts.removeEmail" },
  phone: { label: "settings.vault.contacts.phones", add: "settings.vault.contacts.addPhone", one: "settings.vault.contacts.onePhone", many: "settings.vault.contacts.phoneCount", remove: "settings.vault.contacts.removePhone" },
  address: { label: "settings.vault.contacts.addresses", add: "settings.vault.contacts.addAddress", one: "settings.vault.contacts.oneAddress", many: "settings.vault.contacts.addressCount", remove: "settings.vault.contacts.removeAddress" },
};

const FIELDS: readonly ContactField[] = ["email", "phone", "address"];

export function contactCounts(contact: Pick<VaultContact, "emails" | "phones" | "addresses">): string {
  return FIELDS.flatMap((field) => {
    const count = contact[LIST_OF[field]].length;
    if (!count) return [];
    const words = FIELD_WORDS[field];
    return [count === 1 ? t(words.one) : t(words.many, { count })];
  }).join(", ");
}

type Draft = Required<ContactInput>;

const emptyDraft: Draft = { name: "", relation: "", emails: [], phones: [], addresses: [] };

const sent = (draft: Draft): Draft => ({
  name: draft.name.trim(),
  relation: draft.relation.trim(),
  emails: draft.emails.map((value) => value.trim()).filter(Boolean),
  phones: draft.phones.map((value) => value.trim()).filter(Boolean),
  addresses: draft.addresses.map((value) => value.trim()).filter(Boolean),
});

function ContactDialog({ contact, onSaved, onClose }: { contact: VaultContact | null; onSaved: () => Promise<void>; onClose: () => void }) {
  const [draft, setDraft] = useState<Draft>(() => contact
    ? { name: contact.name, relation: contact.relation, emails: [...contact.emails], phones: [...contact.phones], addresses: [...contact.addresses] }
    : emptyDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (change: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await change();
      await onSaved();
      onClose();
    } catch (cause) {
      setError(friendlyError(cause, t("settings.vault.contacts.saveError")));
    } finally {
      setBusy(false);
    }
  };
  const save = () => run(() => api(contact ? `${CONTACTS}/${encodeURIComponent(contact.id)}` : CONTACTS, {
    method: contact ? "PUT" : "POST",
    body: JSON.stringify(sent(draft)),
  }));
  const remove = async () => {
    if (!contact) return;
    const sure = await askConfirm({
      title: t("settings.vault.contacts.deleteTitle", { name: contact.name }),
      body: t("settings.vault.contacts.deleteBody"),
      confirmLabel: t("settings.vault.contacts.delete"),
    });
    if (sure) await run(() => api(`${CONTACTS}/${encodeURIComponent(contact.id)}`, { method: "DELETE" }));
  };
  const setValues = (field: ContactField, values: string[]) => setDraft((current) => ({ ...current, [LIST_OF[field]]: values }));

  return (
    <FormDialog
      data-panel-modal="vault-contact"
      title={contact ? contact.name : t("settings.vault.contacts.add")}
      saveLabel={t("common.save")}
      canSave={Boolean(draft.name.trim())}
      busy={busy}
      error={error}
      onSave={save}
      onClose={onClose}
    >
      <FormField label={t("settings.vault.contacts.name")}>
        <input data-autofocus data-contact-field="name" value={draft.name} maxLength={CONTACT_NAME_MAX} onChange={(event) => setDraft({ ...draft, name: event.target.value })} className={cn(textFieldCls, "bg-ink/[0.04]")} />
      </FormField>
      <FormField label={t("settings.vault.contacts.relation")}>
        <input data-contact-field="relation" value={draft.relation} maxLength={CONTACT_NAME_MAX} placeholder={t("settings.vault.contacts.relationExample")}
          onChange={(event) => setDraft({ ...draft, relation: event.target.value })} className={cn(textFieldCls, "bg-ink/[0.04]")} />
      </FormField>
      {FIELDS.map((field) => {
        const values = draft[LIST_OF[field]];
        const words = FIELD_WORDS[field];
        return (
          <fieldset key={field} data-contact-list={field} className="m-0 flex flex-col gap-1 border-0 p-0">
            <legend className="mb-1 px-3 text-[13px] leading-[18px] tracking-[0.015em] text-ink-secondary">{t(words.label)}</legend>
            {values.map((value, index) => (
              <div key={index} className="flex items-center gap-1">
                <input data-contact-field={`${field}:${index}`} value={value} maxLength={CONTACT_VALUE_MAX}
                  type={field === "email" ? "email" : field === "phone" ? "tel" : "text"}
                  aria-label={`${t(words.label)} ${index + 1}`}
                  onChange={(event) => setValues(field, values.map((old, at) => at === index ? event.target.value : old))}
                  className={cn(textFieldCls, "bg-ink/[0.04]")} />
                <RowIconButton icon="close" label={t(words.remove)} onClick={() => setValues(field, values.filter((_, at) => at !== index))} />
              </div>
            ))}
            {values.length < CONTACT_VALUES_MAX && (
              <div><LabelAction data-panel-action={`add-${field}`} onClick={() => setValues(field, [...values, ""])}>{t(words.add)}</LabelAction></div>
            )}
          </fieldset>
        );
      })}
      {contact && (
        <div className="flex justify-start">
          <button type="button" data-contact-action="delete" className={mdSecondaryCls} disabled={busy} onClick={() => void remove()}>{t("settings.vault.contacts.delete")}</button>
        </div>
      )}
    </FormDialog>
  );
}

type ContactsState = "loading" | "ready" | "absent" | "failed";

export function useVaultContacts(active = true): {
  contacts: VaultContact[];
  state: ContactsState;
  load: () => Promise<void>;
  edit: (contact: VaultContact | "new") => void;
  dialog: ReactNode;
} {
  const [contacts, setContacts] = useState<VaultContact[]>([]);
  const [state, setState] = useState<ContactsState>("loading");
  const [open, setOpen] = useState<VaultContact | "new" | null>(null);

  const load = useCallback(async () => {
    try {
      const answer = await api<{ contacts: VaultContact[] }>(CONTACTS);
      setContacts(answer.contacts);
      setState("ready");
    } catch (cause) {
      setState(cause instanceof ApiError && cause.status === 404 ? "absent" : "failed");
    }
  }, []);
  useEffect(() => { if (active) void load(); }, [active, load]);

  return {
    contacts,
    state,
    load,
    edit: setOpen,
    dialog: (
      <AnimatePresence>
        {open && <ContactDialog key={open === "new" ? "new" : open.id} contact={open === "new" ? null : open} onSaved={load} onClose={() => setOpen(null)} />}
      </AnimatePresence>
    ),
  };
}

export function VaultContacts() {
  const { contacts, state, load, edit, dialog } = useVaultContacts();

  if (state === "absent" || state === "loading") return null;
  return (
    <>
      <Card data-settings-block="vault-contacts" label={t("settings.vault.contacts.title")}
        action={state === "ready"
          ? <LabelAction data-panel-action="add-contact" onClick={() => edit("new")}>{t("settings.vault.contacts.add")}</LabelAction>
          : <LabelAction data-panel-action="retry-contacts" onClick={() => void load()}>{t("common.tryAgain")}</LabelAction>}
        footnote={t("settings.vault.contacts.footnote")}>
        {state === "failed" ? (
          <NoteRow tone="warn">{t("settings.vault.contacts.loadError")}</NoteRow>
        ) : contacts.length ? contacts.map((contact) => (
          <NavRow key={contact.id} data-settings-open={`contact:${contact.id}`} title={contact.name} hint={contact.relation || undefined}
            value={contactCounts(contact) || undefined} onClick={() => edit(contact)} />
        )) : (
          <NoteRow>{t("settings.vault.contacts.empty")}</NoteRow>
        )}
      </Card>
      {dialog}
    </>
  );
}
