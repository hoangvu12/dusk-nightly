import { useEffect, useState } from "react";
import { Loader2, ShieldAlert } from "../icons";
import { t } from "@/lib/i18n";
import { friendlyError } from "@/lib/plain-error";
import { api } from "@/state/api";
import { NoticeCard, NotNowButton, PRIMARY_BUTTON } from "./NoticeCard";

type FirewallState = { state: { blocked: boolean } };

export function useFirewallBlock(ask: boolean) {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    if (!ask) return;
    let live = true;
    void api<FirewallState>("/api/desktop-app/firewall/check", { method: "POST", body: "{}", background: true })
      .then(({ state }) => { if (live) setBlocked(state.blocked); }, () => {});
    return () => { live = false; };
  }, [ask]);
  const fix = async () => {
    const { state } = await api<FirewallState>("/api/desktop-app/firewall/fix", { method: "POST", body: "{}" });
    setBlocked(state.blocked);
    return state.blocked;
  };
  return { blocked, fix, dismiss: () => setBlocked(false) };
}

export function FirewallCard({ onFix, onDismiss }: { onFix: () => Promise<boolean>; onDismiss: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const fix = () => {
    if (busy) return;
    setBusy(true); setFailed(null);
    void onFix().then((blocked) => { if (blocked) setFailed(t("firewall.stillBlocked")); }, (cause: unknown) => setFailed(friendlyError(cause)))
      .finally(() => setBusy(false));
  };
  return <NoticeCard titleId="firewall-notice-title" notice="firewall" icon={ShieldAlert} pixel="shield" title={t("firewall.title")} onDismiss={onDismiss}>
    <p className="mb-3 mt-1 text-pretty text-[13px] text-ink-secondary">{t("firewall.body")}</p>
    {failed && <p role="alert" className="mb-3 text-[12px] text-danger">{failed}</p>}
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" data-firewall-fix="" className={PRIMARY_BUTTON} disabled={busy} aria-busy={busy || undefined} onClick={fix}>
        {busy && <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />}
        {t("firewall.fix")}
      </button>
      <NotNowButton onClick={onDismiss} />
    </div>
  </NoticeCard>;
}
