import { useMemo, useRef, useState, type CSSProperties } from "react";
import * as glyphs from "../../icons";
import { CircleAlert, ImageOff, Maximize2, Pause, Play, type GlyphIcon } from "../../icons";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { UiComponent } from "../../../shared/ui-card";
import { ChatMarkdown } from "../ChatMarkdown";
import { CodeBlock } from "../CodeBlock";
import { WidgetBadge, WidgetImage, WidgetProgress } from "../widget/WidgetContent";
import { useWidgetForm, WidgetFormProvider } from "../widget/WidgetControls";

const text = (component: UiComponent, field: string): string | undefined =>
  typeof component[field] === "string" ? component[field] : undefined;

const UI_GLYPHS: ReadonlyMap<string, GlyphIcon> = new Map(
  Object.values(glyphs as Record<string, unknown>)
    .filter((value): value is GlyphIcon => typeof value === "function" && typeof (value as Partial<GlyphIcon>).slug === "string")
    .map((glyph) => [glyph.slug.replace(/(?<=[a-z]{2})(\d)/g, "-$1").replace(/-icon$/, ""), glyph]),
);

export function UiIcon({ component, style }: { component: UiComponent; style?: CSSProperties }) {
  const Glyph = UI_GLYPHS.get(String(component.name));
  return Glyph ? <Glyph data-ui-component={component.id} size={16} strokeWidth={1.8} style={style} className="shrink-0" /> : null;
}

export function UiDivider({ component, style }: { component: UiComponent; style?: CSSProperties }) {
  return component.axis === "vertical"
    ? <div data-ui-component={component.id} role="separator" aria-orientation="vertical" style={style} className="mx-1 min-h-[18px] w-px shrink-0 self-stretch bg-ink/[0.12]" />
    : <div data-ui-component={component.id} role="separator" style={style} className="my-1 h-px shrink-0 bg-ink/[0.12]" />;
}

export function UiBadge({ component, style }: { component: UiComponent; style?: CSSProperties }) {
  return (
    <div data-ui-component={component.id} style={style} className="flex shrink-0">
      <WidgetBadge node={{ type: "Badge", id: component.id, label: text(component, "text"), color: text(component, "color"), variant: text(component, "variant"), size: text(component, "size") }} />
    </div>
  );
}

export function UiProgress({ component, style }: { component: UiComponent; style?: CSSProperties }) {
  return (
    <div data-ui-component={component.id} style={style} className="min-w-0">
      <WidgetProgress node={{ type: "Progress", id: component.id, value: component.value, label: text(component, "label") }} />
    </div>
  );
}

export function UiMarkdown({ component, style }: { component: UiComponent; style?: CSSProperties }) {
  return (
    <div data-ui-component={component.id} style={style} className="min-w-0 text-[14px] text-ink [&_.chat-md]:leading-[21px]!">
      <ChatMarkdown text={text(component, "text") ?? ""} />
    </div>
  );
}

export function UiCodeBlock({ component, style }: { component: UiComponent; style?: CSSProperties }) {
  return (
    <div data-ui-component={component.id} style={style} className="min-w-0 [&>.chat-code-block]:my-0">
      <CodeBlock code={text(component, "code") ?? ""} lang={text(component, "language") ?? ""} />
    </div>
  );
}

const IMAGE_SIZE: Record<string, string> = {
  icon: "size-6 rounded-md",
  avatar: "size-10 rounded-full",
  smallFeature: "w-24 rounded-[10px]",
};
const FIT: Record<string, CSSProperties["objectFit"]> = { contain: "contain", cover: "cover", fill: "fill", none: "none", scaleDown: "scale-down" };

const FAILED = "flex w-full flex-col items-center justify-center gap-1 rounded-xl bg-inset p-3 text-center text-[12px] leading-4 text-danger";

/** Security: a remote image waits for a click; mounting it would request whatever address the bot wrote. */
export function UiImage({ component, style, allowed, allow }: { component: UiComponent; style?: CSSProperties; allowed: boolean; allow(): void }) {
  const [failed, setFailed] = useState(false);
  const form = useWidgetForm();
  const url = String(component.url);
  const description = text(component, "description");
  if (!allowed) {
    return (
      <div data-ui-component={component.id} style={style} className="flex min-w-0">
        <WidgetFormProvider value={{ ...form, imagesAllowed: false, allowImages: allow }}>
          <WidgetImage node={{ type: "Image", id: component.id, src: url, alt: description }} where={{ axis: "col", gap: 0 }} />
        </WidgetFormProvider>
      </div>
    );
  }
  if (failed) {
    return (
      <div data-ui-component={component.id} style={style} role="img" aria-label={t("uiCard.image.failed")} className={cn(FAILED, "min-h-[88px]")}>
        <ImageOff aria-hidden="true" size={18} className="shrink-0" />
        <span>{t("uiCard.image.failed")}</span>
      </div>
    );
  }
  return (
    <img
      data-ui-component={component.id}
      src={url}
      alt={description ?? ""}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => setFailed(true)}
      style={{ ...style, objectFit: FIT[String(component.fit ?? "cover")] }}
      className={cn("block max-w-full shrink-0", IMAGE_SIZE[String(component.variant)] ?? "w-full rounded-xl", component.variant === "smallFeature" && "aspect-square")}
    />
  );
}

function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function useMediaLoadedOnPlay<T extends HTMLMediaElement>() {
  const ref = useRef<T>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [failed, setFailed] = useState(false);
  const toggle = () => {
    const media = ref.current;
    if (!media) return;
    if (media.paused) void media.play().catch(() => setPlaying(false));
    else media.pause();
  };
  const events = {
    ref,
    preload: "none",
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: () => setPlaying(false),
    onTimeUpdate: () => setTime(ref.current?.currentTime ?? 0),
    onLoadedMetadata: () => setDuration(Number.isFinite(ref.current?.duration) ? ref.current!.duration : 0),
    onError: () => setFailed(true),
  } as const;
  return { ref, playing, time, duration, failed, toggle, events };
}

const MEDIA_KEY = "flex size-7 shrink-0 items-center justify-center rounded-full hover:bg-white/12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus";

export function UiVideo({ component, style, imagesAllowed }: { component: UiComponent; style?: CSSProperties; imagesAllowed: boolean }) {
  const media = useMediaLoadedOnPlay<HTMLVideoElement>();
  const [started, setStarted] = useState(false);
  const poster = imagesAllowed || started ? text(component, "posterUrl") : undefined;
  if (media.failed) {
    return (
      <div data-ui-component={component.id} style={style} role="img" aria-label={t("uiCard.video.failed")} className={cn(FAILED, "aspect-video gap-1.5")}>
        <CircleAlert aria-hidden="true" size={18} className="shrink-0" />
        <span>{t("uiCard.video.failed")}</span>
      </div>
    );
  }
  const play = () => {
    setStarted(true);
    media.toggle();
  };
  const label = media.playing ? t("uiCard.media.pause") : t("uiCard.media.play");
  return (
    <div data-ui-component={component.id} style={style} className="min-w-0 overflow-hidden rounded-xl bg-black text-white">
      <div className="relative">
        <video {...media.events} src={String(component.url)} poster={poster} playsInline onClick={play} className="block aspect-video w-full bg-black" />
        {!started && (
          <button
            type="button"
            aria-label={t("uiCard.media.play")}
            onClick={play}
            className="absolute left-1/2 top-1/2 flex size-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-black transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            <Play aria-hidden="true" size={18} fill="currentColor" className="ms-0.5" />
          </button>
        )}
      </div>
      <div className="flex h-9 items-center gap-2 px-1.5">
        <button type="button" aria-label={label} onClick={play} className={MEDIA_KEY}>
          {media.playing ? <Pause aria-hidden="true" size={14} fill="currentColor" /> : <Play aria-hidden="true" size={14} fill="currentColor" />}
        </button>
        <span className="shrink-0 text-[13px] leading-[18px] tabular-nums text-white/68">{clock(media.time)} / {clock(media.duration)}</span>
        <span aria-hidden="true" className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-white/18">
          <span className="block h-full bg-white" style={{ width: `${media.duration ? Math.min(100, (media.time / media.duration) * 100) : 0}%` }} />
        </span>
        <button type="button" aria-label={t("uiCard.video.fullScreen")} onClick={() => void media.ref.current?.requestFullscreen?.().catch(() => {})} className={MEDIA_KEY}>
          <Maximize2 aria-hidden="true" size={14} />
        </button>
      </div>
    </div>
  );
}

const BARS = 36;

function waveform(seed: string): string[] {
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return Array.from({ length: BARS }, (_, index) => {
    hash = Math.imul(hash ^ (index + 1), 16777619);
    const level = ((hash >>> 0) % 1000) / 1000;
    return `${Math.round(10 + level * 14)}px`;
  });
}

export function UiAudioPlayer({ component, style }: { component: UiComponent; style?: CSSProperties }) {
  const media = useMediaLoadedOnPlay<HTMLAudioElement>();
  const url = String(component.url);
  const name = text(component, "description");
  const bars = useMemo(() => waveform(url), [url]);
  const progress = media.duration ? media.time / media.duration : 0;
  const label = media.playing
    ? name ? t("uiCard.media.pauseNamed", { name }) : t("uiCard.media.pause")
    : name ? t("uiCard.media.playNamed", { name }) : t("uiCard.media.play");
  return (
    <div data-ui-component={component.id} style={style} className="flex h-8 min-w-0 items-center rounded-full bg-ink/[0.08] pe-3">
      <audio {...media.events} src={url} />
      <button
        type="button"
        aria-label={label}
        onClick={media.toggle}
        disabled={media.failed}
        className="ms-1.5 me-1 flex size-6 shrink-0 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-ink/[0.07] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-40"
      >
        {media.playing ? <Pause aria-hidden="true" size={14} fill="currentColor" /> : <Play aria-hidden="true" size={14} fill="currentColor" />}
      </button>
      <span aria-hidden="true" className="me-2.5 h-8 w-[0.5px] shrink-0 bg-ink/[0.06]" />
      {media.failed ? (
        <span className="min-w-0 flex-1 truncate text-[13px] leading-[18px] text-danger">{t("uiCard.audio.failed")}</span>
      ) : (
        <span className="relative me-2.5 flex h-8 min-w-0 flex-1 items-center">
          <span aria-hidden="true" className="flex h-full w-full items-center justify-between gap-px overflow-hidden">
            {bars.map((height, index) => (
              <span key={index} className={cn("w-[1.5px] shrink-0 rounded-full", index / bars.length < progress ? "bg-ink/[0.56]" : "bg-ink/[0.2]")} style={{ height }} />
            ))}
          </span>
          <input
            type="range"
            aria-label={t("uiCard.media.seek")}
            min={0}
            max={media.duration}
            step={0.1}
            value={Math.min(media.time, media.duration)}
            disabled={!media.duration}
            onChange={(event) => {
              if (media.ref.current) media.ref.current.currentTime = Number(event.currentTarget.value);
            }}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
          />
        </span>
      )}
      <span className="shrink-0 text-[13px] leading-[18px] tabular-nums text-ink-secondary">{clock(media.playing || media.time > 0 ? media.time : media.duration)}</span>
    </div>
  );
}
