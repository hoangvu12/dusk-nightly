import { cn } from "@/lib/cn";
import { Icon, type IconName } from "../Icon";

export type NoticeTone = "info" | "warning" | "danger" | "success";

/** calm by default: info and a heads-up share the quiet info mark; only an error is red */
const PICTURE: Record<NoticeTone, { name: IconName; ink: string }> = {
  info: { name: "info", ink: "text-ink-secondary" },
  warning: { name: "info", ink: "text-ink-secondary" },
  danger: { name: "exclamation-circle", ink: "text-danger" },
  success: { name: "check-circle", ink: "text-success" },
};

/** The one small icon that carries a notice's tone, or what it is about; the words stay ink. */
export function NoticeGlyph({ tone, icon }: { tone: NoticeTone; icon?: IconName }) {
  const picture = icon ? { name: icon, ink: "text-ink-secondary" } : PICTURE[tone];
  return (
    <span aria-hidden="true" className={cn("flex size-5 shrink-0 items-center justify-center", picture.ink)}>
      <Icon name={picture.name} size={16} />
    </span>
  );
}
