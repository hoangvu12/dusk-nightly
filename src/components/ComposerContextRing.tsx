import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { CONTEXT_WARNING_PERCENT } from "@/lib/context-warning";
import { activeLocale, t } from "@/lib/i18n";
import { contextShare } from "@/lib/usage";
import type { TaskUsage } from "@/state/store";
import { HOVER_CLOSE_GRACE_MS, HOVER_OPEN_DELAY_MS, placeCard } from "./LinkHoverCard";

const RING_SIZE = 18;
const RING_STROKE = 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

export function ComposerContextRing({ usage }: { usage: TaskUsage | undefined }) {
  const share = usage ? contextShare(usage) : null;
  const [open, setOpen] = useState(false);
  const id = useId();
  const ringRef = useRef<HTMLButtonElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const later = (value: boolean, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(value), ms);
  };
  const now = (value: boolean) => {
    clearTimeout(timer.current);
    setOpen(value);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const ring = ringRef.current, card = cardRef.current;
      if (!ring || !card) return;
      const at = ring.getBoundingClientRect();
      const box = ring.closest("[data-tour='composer']")?.getBoundingClientRect() ?? at;
      const spot = placeCard({ left: at.left, right: at.right, width: at.width, top: box.top, bottom: box.bottom, height: box.height },
        { width: card.offsetWidth, height: card.offsetHeight }, { width: window.innerWidth, height: window.innerHeight });
      card.style.left = `${Math.min(spot.left, Math.max(0, box.right - card.offsetWidth))}px`;
      card.style.top = `${spot.top}px`;
      card.style.visibility = "visible";
    };
    place();
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!ringRef.current?.contains(target) && !cardRef.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      clearTimeout(timer.current);
      setOpen(false);
    };
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  if (!share?.window || share.percent === undefined) return null;
  const { tokens, window: size, percent } = share;
  const full = Math.min(1, tokens / size);
  const near = percent >= CONTEXT_WARNING_PERCENT;
  const count = (value: number) => new Intl.NumberFormat(activeLocale()).format(value);
  const percentLabel = new Intl.NumberFormat(activeLocale(), { style: "percent", maximumFractionDigits: 0 }).format(percent / 100);

  return (
    <>
      <button
        ref={ringRef}
        type="button"
        data-context-ring=""
        aria-label={t("composer.context.name", { percent: percentLabel })}
        aria-describedby={open ? id : undefined}
        onPointerEnter={(event) => { if (event.pointerType !== "touch") later(true, HOVER_OPEN_DELAY_MS); }}
        onPointerLeave={(event) => { if (event.pointerType !== "touch") later(false, HOVER_CLOSE_GRACE_MS); }}
        onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) now(true); }}
        onBlur={() => now(false)}
        onClick={() => now(!open)}
        className={cn("-mx-[5px] flex size-7 shrink-0 items-center justify-center rounded-full", near ? "text-warning" : "text-ink/[0.56] hover:text-ink")}
      >
        <svg width={RING_SIZE} height={RING_SIZE} viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`} fill="none" aria-hidden="true" className="-rotate-90">
          <circle cx={RING_SIZE / 2} cy={RING_SIZE / 2} r={RING_RADIUS} stroke="currentColor" strokeWidth={RING_STROKE} opacity={0.25} />
          <circle cx={RING_SIZE / 2} cy={RING_SIZE / 2} r={RING_RADIUS} stroke="currentColor" strokeWidth={RING_STROKE} strokeLinecap="round"
            strokeDasharray={RING_LENGTH} strokeDashoffset={RING_LENGTH * (1 - full)} />
        </svg>
      </button>
      {open && createPortal(
        <div
          ref={cardRef}
          id={id}
          role="tooltip"
          data-context-card=""
          data-state="open"
          className="link-preview popover-surface fixed z-50 flex w-64 origin-bottom flex-col rounded-[16px] border-[0.5px] border-ink/10 p-3 text-[13px] leading-5 text-ink shadow-(--shadow-popover)"
          style={{ left: 0, top: 0, visibility: "hidden" }}
          onPointerEnter={(event) => { if (event.pointerType !== "touch") clearTimeout(timer.current); }}
          onPointerLeave={(event) => { if (event.pointerType !== "touch") later(false, HOVER_CLOSE_GRACE_MS); }}
        >
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-ink-secondary">{t("composer.context.title")}</span>
            <span className="tabular-nums">{percentLabel}</span>
          </div>
          <div aria-hidden="true" className="mt-2 h-1 overflow-hidden rounded-full bg-ink/10">
            <div className={cn("h-full rounded-full", near ? "bg-warning" : "bg-ink/60")} style={{ width: `${full * 100}%` }} />
          </div>
          <div className="mt-2.5 tabular-nums">{t("composer.context.used", { tokens: count(tokens), window: count(size) })}</div>
          <div className="tabular-nums text-ink-secondary">{t("composer.context.remaining", { tokens: count(Math.max(0, size - tokens)) })}</div>
        </div>,
        document.body,
      )}
    </>
  );
}
