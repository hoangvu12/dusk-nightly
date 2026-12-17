import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { friendlyError } from "@/lib/plain-error";
import { ApiError } from "@/state/api";
import { keyIn, keyInSend, maskKey, offerToSecretCard, openSecretCard, storeInVault, suggestedName, withoutKey, withVaultRef, type KeyInSend } from "@/lib/composer-secret";
import type { Message } from "@/state/store";
import { vaultRef, vaultSecretName } from "../../shared/vault-ref";
import type { FollowUp } from "../../shared/follow-up";
import { CARD_ACTION, ChatErrorCard } from "./ChatErrorBanner";
import { FormField } from "./ListRows";
import { fieldLabelCls, GrokDialog, mdPrimaryCls, mdSecondaryCls, textFieldCls } from "./ui/GrokDialog";

export function ComposerKeyWarning({ botName, cardLabel, onKeepOut, onSendAnyway, onDismiss }: {
  botName: string;
  cardLabel: string;
  onKeepOut: () => void;
  onSendAnyway: () => void;
  onDismiss: () => void;
}) {
  return (
    <div data-composer-key-warning="" className="mb-2" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onDismiss(); } }}>
      <ChatErrorCard
        tone="warning"
        icon="key"
        title={t("composer.key.title")}
        onDismiss={onDismiss}
        actions={<>
          <button type="button" autoFocus data-key-keep-out onClick={onKeepOut} className={cn(CARD_ACTION, "font-medium")}>{t("composer.key.toCard")}</button>
          <button type="button" data-key-send-anyway onClick={onSendAnyway} className={CARD_ACTION}>{t("composer.key.sendAnyway")}</button>
        </>}
      >
        <span className="mt-0.5 block text-ink-secondary">{t("composer.key.cardBody", { label: cardLabel, name: botName })}</span>
      </ChatErrorCard>
    </div>
  );
}

export function VaultKeyDialog({ botName, keyValue, name: suggested, asIsLabel, onStore, onAsIs, onClose }: {
  botName: string;
  keyValue: string;
  name: string;
  asIsLabel: string;
  onStore: (name: string) => Promise<void>;
  onAsIs: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(suggested);
  const [nameWrong, setNameWrong] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [storing, setStoring] = useState(false);
  const formId = useId();
  const ruleId = useId();
  const store = async (event: FormEvent) => {
    event.preventDefault();
    if (storing) return;
    const chosen = name.trim();
    if (!vaultSecretName(chosen)) { setNameWrong(true); return; }
    setStoring(true); setError(null);
    try {
      await onStore(chosen);
    } catch (cause) {
      setError(cause instanceof ApiError && cause.body?.code === "home_offline" ? t("composer.vault.homeOffline") : friendlyError(cause, t("composer.vault.failed")));
      setStoring(false);
    }
  };
  return (
    <GrokDialog
      data-panel-modal="vault-key"
      title={t("composer.vault.title")}
      description={t("composer.vault.body", { name: botName })}
      width={420}
      onClose={onClose}
      footer={<div className="flex w-full flex-wrap items-center justify-end gap-2">
        <span role="alert" data-vault-key-error="" className="basis-full text-end text-[12px] leading-4 text-danger empty:hidden">{error}</span>
        <button type="button" data-vault-key-as-is="" disabled={storing} onClick={onAsIs} className={mdSecondaryCls}>{asIsLabel}</button>
        <button type="submit" form={formId} data-vault-key-store="" disabled={storing} className={mdPrimaryCls}>
          {storing ? t("composer.vault.storing") : t("composer.vault.store")}
        </button>
      </div>}
    >
      <form id={formId} onSubmit={(event) => void store(event)} className="flex flex-col gap-3 pb-2">
        <div className="flex flex-col gap-1">
          <span className={fieldLabelCls}>{t("composer.vault.key")}</span>
          <span dir="ltr" data-vault-key-masked="" className="px-3 font-mono text-[13px] leading-[18px] text-ink">{maskKey(keyValue)}</span>
        </div>
        <FormField label={t("composer.vault.name")}>
          <input data-autofocus="" data-vault-key-name="" value={name} maxLength={80} spellCheck={false} autoComplete="off" disabled={storing}
            aria-invalid={nameWrong || undefined} aria-describedby={nameWrong ? ruleId : undefined}
            onChange={(event) => { setName(event.target.value); setNameWrong(false); }} className={textFieldCls} />
        </FormField>
        {nameWrong && <p id={ruleId} role="alert" className="m-0 px-3 text-[12px] leading-4 text-danger">{t("composer.vault.nameRule")}</p>}
      </form>
    </GrokDialog>
  );
}

type Held = KeyInSend & { at: string; followUp: FollowUp | undefined; pasted?: { text: string; start: number; end: number } };

export function useKeyGate({ text, clearOnChange, messages, botName, bots, keep, replaceInDraft, landPaste, focus }: {
  text: string;
  clearOnChange: string;
  messages: readonly Message[] | undefined;
  botName: string;
  bots: readonly string[];
  /** puts the words, keys taken out, back in the field */
  keep: (rest: string) => void;
  replaceInDraft: (key: string, replacement: string) => void;
  landPaste: (pasted: string, start: number, end: number) => void;
  /** returns the caret to the field once the warning is gone, unless the key's Secrets card took it */
  focus: () => void;
}) {
  const [holding, setHeld] = useState<Held | null>(null);
  const held = holding?.at === clearOnChange ? holding : null;
  const [resend, setResend] = useState<{ followUp: FollowUp | undefined } | null>(null);
  const passing = useRef(false);
  const sendsAsIs = useRef(new Set<string>());
  const sendNow = useRef<(followUp: FollowUp | undefined) => void>(() => {});
  useLayoutEffect(() => {
    if (!resend) return;
    setResend(null);
    sendNow.current(resend.followUp);
  }, [resend]);

  const holds = (body: string, followUp: FollowUp | undefined): boolean => {
    const key = passing.current ? null : keyInSend(body, messages, sendsAsIs.current);
    setHeld(key && { ...key, at: clearOnChange, followUp });
    return key !== null;
  };
  const holdsPaste = (value: string, start: number, end: number): boolean => {
    const key = openSecretCard(messages) ? null : keyIn(value, sendsAsIs.current);
    if (key) setHeld({ key, cardId: null, at: clearOnChange, followUp: undefined, pasted: { text: value, start, end } });
    return key !== null;
  };
  const sendAsIs = (send: (followUp: FollowUp | undefined) => void, followUp: FollowUp | undefined) => {
    passing.current = true;
    try { send(followUp); } finally { passing.current = false; }
  };

  const warning = (send: (followUp: FollowUp | undefined) => void): ReactNode => {
    sendNow.current = send;
    const card = held?.cardId ? messages?.find((message) => message.id === held.cardId)?.secret?.label : undefined;
    return <>
      {held && card && (
        <ComposerKeyWarning
          botName={botName}
          cardLabel={card}
          onKeepOut={() => {
            setHeld(null);
            offerToSecretCard(held.cardId!, held.key);
            keep(withoutKey(text, held.key));
          }}
          onSendAnyway={() => sendAsIs(send, held.followUp)}
          onDismiss={() => { setHeld(null); focus(); }}
        />
      )}
      <AnimatePresence>
        {held && !held.cardId && (
          <VaultKeyDialog
            key="vault-key"
            botName={botName}
            keyValue={held.key}
            name={suggestedName(held.key, text)}
            asIsLabel={t(held.pasted ? "composer.vault.pasteAsIs" : "composer.vault.sendAsIs")}
            onStore={async (name) => {
              await storeInVault(name, held.key, bots);
              setHeld(null);
              if (held.pasted) landPaste(withVaultRef(held.pasted.text, held.key, name), held.pasted.start, held.pasted.end);
              else replaceInDraft(held.key, vaultRef(name));
              setResend({ followUp: held.followUp });
            }}
            onAsIs={() => {
              setHeld(null);
              if (!held.pasted) { sendAsIs(send, held.followUp); return; }
              sendsAsIs.current.add(held.key);
              landPaste(held.pasted.text, held.pasted.start, held.pasted.end);
              focus();
            }}
            onClose={() => { setHeld(null); focus(); }}
          />
        )}
      </AnimatePresence>
    </>;
  };
  return { holds, holdsPaste, warning };
}
