import type { FocusEvent as ReactFocusEvent, PointerEvent as ReactPointerEvent } from "react";
import { TAKO_LOOK_IDS, type TakoLookId } from "../../shared/tako-looks";
import type { MascotFaceColor } from "../../shared/bot-avatar";
import { t } from "@/lib/i18n";
import { upperFirst } from "@/lib/lower-first";
import { cn } from "@/lib/cn";
import type { MausColor } from "@/lib/mascot";
import { MausAvatar } from "./Avatar";

const TILE = 44;
const MARK = 28;
const ROOM_ABOVE = 11;

export const lookName = (id: TakoLookId) => upperFirst(id.replace(/-/g, " "));

export function LookGrid({ color, faceColor, selected, disabled, onPick, onPointerEnter, onFocus, onPointerLeave, onBlur }: {
  color: MausColor;
  faceColor?: MascotFaceColor | null;
  selected: TakoLookId | null;
  disabled?: boolean;
  onPick: (id: TakoLookId) => void;
  onPointerEnter?: (event: ReactPointerEvent<HTMLElement>) => void;
  onFocus?: (event: ReactFocusEvent<HTMLElement>) => void;
  onPointerLeave?: () => void;
  onBlur?: () => void;
}) {
  return (
    <div
      role="group"
      aria-label={t("botPanel.avatar.looks")}
      data-look-grid=""
      className="grid grid-cols-7 justify-items-center gap-0.5 self-center py-1.5"
      onPointerLeave={onPointerLeave}
      onBlur={onBlur}
    >
      {TAKO_LOOK_IDS.map((id) => (
        <button
          key={id}
          type="button"
          aria-label={t("botPanel.avatar.lookNamed", { name: lookName(id) })}
          aria-pressed={id === selected}
          disabled={disabled}
          onClick={() => onPick(id)}
          onPointerEnter={onPointerEnter}
          onFocus={onFocus}
          className={cn(
            "relative cursor-pointer appearance-none rounded-[9px] border-0 bg-transparent p-0 outline-none transition-colors duration-[120ms] hover:bg-raised-hover focus-visible:shadow-[0_0_0_2px_var(--color-focus)] focus-visible:outline-none! disabled:cursor-default disabled:opacity-50",
            id === selected && "bg-raised shadow-[0_0_0_1px_color-mix(in_srgb,var(--color-ink)_24%,transparent)]",
          )}
          style={{ width: TILE, height: TILE }}
        >
          <span className="absolute left-1/2 -translate-x-1/2" style={{ top: ROOM_ABOVE }}>
            <MausAvatar look={id} color={color} faceColor={faceColor} size={MARK} animated={false} trackPointer={false} />
          </span>
        </button>
      ))}
    </div>
  );
}
