import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { MausAvatar } from "@/components/Avatar";
import { LookGrid } from "@/components/LookGrid";
import { WorkingDots } from "@/components/WorkingIndicator";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { PICKER_COLORS, colorSwatch, type MausColor } from "@/lib/mascot";
import { useStore } from "@/state/store";
import { TAKO_LOOK_IDS, type TakoLookId } from "../../../shared/tako-looks";
import { Sheet } from "../Sheet";
import { haptic } from "../haptics";
import type { SheetPageProps } from "./registry";

const COLORS = PICKER_COLORS;
const pick = <T,>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)]!;

function moveRadio(event: KeyboardEvent<HTMLDivElement>) {
  const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (!step && event.key !== "Home" && event.key !== "End") return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role='radio']"));
  const current = buttons.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  event.preventDefault();
  const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (current + step + buttons.length) % buttons.length;
  buttons[index]?.focus();
  buttons[index]?.click();
}

export function CreateBotSheet({ open, onClose, onOpenChat }: SheetPageProps<"create">) {
  const { state, dispatch } = useStore();
  const [name, setName] = useState("");
  const [look, setLook] = useState<TakoLookId>(() => pick(TAKO_LOOK_IDS));
  const [color, setColor] = useState<MausColor>(() => pick(COLORS));
  const [error, setError] = useState(false);
  const nameId = useId();
  const pending = state.botCreationPending === true;
  useEffect(() => { if (open) { setName(""); setError(false); setLook(pick(TAKO_LOOK_IDS)); setColor(pick(COLORS)); } }, [open]);
  const create = () => {
    if (!name.trim() || pending) return;
    setError(false);
    dispatch({
      type: "newBot",
      choices: { name: name.trim(), color, look },
      preserveSelection: true,
      onCreated: (bot) => { haptic("success"); onClose(); onOpenChat(bot.id); },
      onError: () => { setError(true); haptic("error"); },
    });
  };
  return (
    <Sheet open={open} onClose={onClose} title={t("mobile.create.title")} full bodyClassName="flex flex-col">
      <form onSubmit={(event) => { event.preventDefault(); create(); }} className="flex flex-1 flex-col gap-4 px-4 pt-1">
        <div className="self-center pt-7">
          <MausAvatar look={look} color={color} size={88} animated={false} label={t("mobile.create.preview")} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameId} className="px-4 text-[14px] font-medium text-ink-secondary">{t("mobile.create.name")}</label>
          <input id={nameId} name="botName" value={name} maxLength={80} autoComplete="off" enterKeyHint="done" onChange={(event) => setName(event.target.value)} placeholder={t("mobile.create.placeholder")} className="h-12 w-full rounded-[16px] border-0 bg-menu px-4 text-[17px] font-medium text-ink outline-none placeholder:text-ink-tertiary focus-visible:ring-2 focus-visible:ring-ink/30" />
        </div>
        <p id={`${nameId}-look`} className="-mb-2.5 px-4 text-[14px] font-medium text-ink-secondary">{t("mobile.create.look")}</p>
        <div className="flex flex-col gap-2 rounded-[16px] bg-menu px-2 py-3">
        <LookGrid color={color} selected={look} onPick={(id) => { if (id !== look) { setLook(id); haptic("pick"); } }} />
        <div role="radiogroup" aria-label={t("mobile.create.colour")} onKeyDown={moveRadio} className="grid grid-cols-5 justify-items-center">
          {COLORS.map((value) => (
            <button key={value} type="button" role="radio" aria-label={t(`mobile.create.colour.${value}`)} aria-checked={value === color} tabIndex={value === color ? 0 : -1} onClick={() => { if (value !== color) { setColor(value); haptic("pick"); } }} className="mobile-press flex size-11 items-center justify-center rounded-full">
              <span className={cn("size-[30px] rounded-full", value === color && "ring-2 ring-ink ring-offset-[3px] ring-offset-(--color-menu)")} style={{ background: colorSwatch(value) }} />
            </button>
          ))}
        </div>
        </div>
        <div className="mt-auto pt-2">
          <button type="submit" disabled={!name.trim() || pending} aria-busy={pending} aria-describedby={!name.trim() ? `${nameId}-hint` : undefined} className="mobile-press flex h-12 w-full items-center justify-center rounded-full bg-ink text-[16px] font-semibold text-app disabled:opacity-40">
            {pending ? <><WorkingDots size={4} /><span className="sr-only">{t("mobile.create.creating")}</span></> : t("mobile.create.submit")}
          </button>
          {!name.trim() && !pending && <p id={`${nameId}-hint`} className="mt-2 text-center text-[14px] font-medium text-ink-secondary">{t("mobile.create.needsName")}</p>}
          {error && <p role="alert" className="mt-3 text-center text-[15px] text-danger">{t("mobile.create.error")}</p>}
        </div>
      </form>
    </Sheet>
  );
}
