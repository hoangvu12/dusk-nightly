import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { ChevronLeft, ChevronRight, CircleAlert, LoaderCircle } from "../../icons";
import { api, ApiError, currentTaskBot, useStore, type Message } from "@/state/store";
import { isRecord, type JsonValue } from "../../../shared/json";
import { cn } from "@/lib/cn";
import { friendlyError } from "@/lib/plain-error";
import { randomUuid } from "@/lib/random-uuid";
import { openExternalLink } from "@/lib/app-links";
import { t } from "@/lib/i18n";
import {
  UI_INPUTS, UI_ROOT_SCOPE, uiAccessibleLabel, uiButtonLabel, uiButtonLink, uiChildIds, uiChildren, uiFailedCheck, uiHeading, uiInputWrite, uiString, type UiCardPayload, type UiComponent, type UiScope,
} from "../../../shared/ui-card";
import { ASK_CARD_LIFT, ASK_CARD_RING } from "../AskCard";
import { formCloseCls, GrokDialog } from "../ui/GrokDialog";
import { SegmentedTabs } from "../ui/SegmentedTabs";
import { WIDGET_BUTTON, WIDGET_BUTTON_LOOK } from "../widget/WidgetControls";
import { WIDGET_ROW } from "../widget/WidgetNodes";
import { ALIGN, CAPTION_SIZE, JUSTIFY, TEXT_SIZE, TITLE_SIZE } from "../widget/widget-style";
import { UiCardInput, type UiInputPlace } from "./UiCardInputs";
import { UiAudioPlayer, UiBadge, UiCodeBlock, UiDivider, UiIcon, UiImage, UiMarkdown, UiProgress, UiVideo } from "./UiCardDisplay";
import { UiChart, UiTable } from "./UiCardData";

const SURFACE = `w-full overflow-hidden rounded-[24px] ${ASK_CARD_RING} ${ASK_CARD_LIFT}`;

const TEXT: Record<string, string> = {
  body: `${TEXT_SIZE.md![0]} text-ink`,
  caption: `${CAPTION_SIZE.sm![0]} text-ink-tertiary`,
};

const HEADING_SIZE: Record<number, string> = { 1: "xl", 2: "lg", 3: "md", 4: "sm", 5: "sm" };
const headingSize = (level: number) => TITLE_SIZE[HEADING_SIZE[level]!]![0];

const JUSTIFY_KEY: Record<string, string> = {
  start: "start", center: "center", end: "end", spaceBetween: "between", spaceAround: "around", spaceEvenly: "evenly", stretch: "stretch",
};
const justify = (value: unknown) => JUSTIFY[JUSTIFY_KEY[String(value ?? "start")]!];

const BUTTON_LOOK_KEY: Record<string, string> = { primary: "primary", default: "secondary", borderless: "quiet" };
const buttonLook = (variant: unknown) => WIDGET_BUTTON_LOOK[BUTTON_LOOK_KEY[String(variant ?? "default")] ?? "secondary"];

interface Tap extends UiInputPlace {
  components: ReadonlyMap<string, UiComponent>;
  card: UiCardPayload;
  pending?: string;
  tap(componentId: string, scope: UiScope): boolean;
  imagesAllowed: boolean;
  allowImages(): void;
}

type Place = { id: string; scope: UiScope; at: Tap };

const weighted = (component: UiComponent): CSSProperties | undefined =>
  typeof component.weight === "number" ? { flex: `${component.weight} 1 0%`, minWidth: 0 } : undefined;

const tapKey = (id: string, scope: UiScope) => `${id}@${scope.path}`;

function UiNode({ id, scope, at, opens }: Place & { opens?: () => void }): ReactNode {
  const component = at.components.get(id);
  if (!component) return null;
  const kids = () => uiChildren(component, scope, at.card.dataModel).map((child, index) => <UiNode key={`${child.id}-${child.scope.path}-${index}`} id={child.id} scope={child.scope} at={at} />);
  const style = weighted(component);
  if (UI_INPUTS.has(component.component)) return <UiCardInput component={component} scope={scope} at={at} style={style} />;
  switch (component.component) {
    case "Text": {
      const heading = uiHeading(uiString(component.text, scope, at.card.dataModel));
      return (
        <div
          data-ui-component={id}
          dir="auto"
          role={heading.level ? "heading" : undefined}
          aria-level={heading.level}
          style={style}
          className={cn("min-w-0 whitespace-pre-wrap break-words", heading.level ? `${headingSize(heading.level)} font-semibold text-ink` : TEXT[String(component.variant ?? "body")] ?? TEXT.body)}
        >
          {heading.text}
        </div>
      );
    }
    case "Row":
      return (
        <div data-ui-component={id} style={style} className={cn("flex min-w-0 flex-wrap gap-2", justify(component.justify), ALIGN[String(component.align ?? "stretch")])}>
          {kids()}
        </div>
      );
    case "Column":
      return (
        <div data-ui-component={id} style={style} className={cn("flex min-w-0 flex-col gap-2", justify(component.justify), ALIGN[String(component.align ?? "stretch")])}>
          {kids()}
        </div>
      );
    case "Card":
      return (
        <div data-ui-component={id} style={style} className="flex min-w-0 flex-col rounded-2xl bg-(--card-fill) px-4 py-3.5 text-ink">
          {kids()}
        </div>
      );
    case "Button": {
      const label = uiButtonLabel(at.card, component, scope);
      const busy = at.pending === tapKey(id, scope);
      return (
        <button
          type="button"
          data-ui-component={id}
          style={style}
          disabled={at.card.done || at.pending !== undefined}
          aria-busy={busy || undefined}
          aria-label={label}
          onClick={(event) => {
            if (!opens) return void at.tap(id, scope);
            event.currentTarget.focus();
            opens();
          }}
          className={cn(WIDGET_BUTTON, "@max-[400px]/uicard:min-w-0 @max-[400px]/uicard:flex-auto", buttonLook(component.variant))}
        >
          {busy && <LoaderCircle aria-hidden="true" size={14} className="shrink-0 animate-spin" />}
          <span dir="auto" className="min-w-0 truncate">{label}</span>
        </button>
      );
    }
    case "List": {
      const across = component.direction === "horizontal";
      return (
        <div data-ui-component={id} role="list" style={style} className={cn("flex min-w-0", across ? "gap-2 overflow-x-auto" : "-mx-2 -my-1.5 flex-col", ALIGN[String(component.align ?? "stretch")])}>
          {uiChildren(component, scope, at.card.dataModel).map((child, index) => (
            <div key={`${child.id}-${child.scope.path}-${index}`} role="listitem" className={cn(WIDGET_ROW, "flex-col justify-center", across && "w-auto shrink-0")}>
              <UiNode id={child.id} scope={child.scope} at={at} />
            </div>
          ))}
        </div>
      );
    }
    case "Tabs":
      return <UiTabs id={id} scope={scope} at={at} />;
    case "Modal":
      return <UiModal id={id} scope={scope} at={at} />;
    case "Carousel":
      return <UiCarousel id={id} scope={scope} at={at} />;
    case "Image":
      return <UiImage component={component} style={style} allowed={at.imagesAllowed} allow={at.allowImages} />;
    case "Icon":
      return <UiIcon component={component} style={style} />;
    case "Video":
      return <UiVideo component={component} style={style} imagesAllowed={at.imagesAllowed} />;
    case "AudioPlayer":
      return <UiAudioPlayer component={component} style={style} />;
    case "Divider":
      return <UiDivider component={component} style={style} />;
    case "Badge":
      return <UiBadge component={component} style={style} />;
    case "Progress":
      return <UiProgress component={component} style={style} />;
    case "Markdown":
      return <UiMarkdown component={component} style={style} />;
    case "CodeBlock":
      return <UiCodeBlock component={component} style={style} />;
    case "Table":
      return <UiTable component={component} scope={scope} data={at.card.dataModel} name={uiAccessibleLabel(component)} style={style} />;
    case "Chart":
      return <UiChart component={component} scope={scope} data={at.card.dataModel} style={style} />;
    default:
      return null;
  }
}

function UiTabs({ id, scope, at }: Place) {
  const component = at.components.get(id)!;
  const tabs = Array.isArray(component.tabs) ? component.tabs.flatMap((tab) => (tab && typeof tab === "object" && !Array.isArray(tab) && typeof tab.child === "string" ? [{ child: tab.child, title: uiString(tab.title, scope, at.card.dataModel) }] : [])) : [];
  const [chosen, setChosen] = useState("0");
  return (
    <div data-ui-component={id} style={weighted(component)} className="flex min-w-0 flex-col gap-3">
      <SegmentedTabs
        tabs={tabs.map((tab, index) => ({ value: String(index), label: tab.title }))}
        value={chosen}
        onChange={setChosen}
        label={uiAccessibleLabel(component) ?? tabs.map((tab) => tab.title).join(", ")}
        className="w-max max-w-full overflow-x-auto rounded-full bg-inset p-1 [scrollbar-width:none]"
      />
      {tabs.map((tab, index) => (
        <div key={index} role="tabpanel" aria-label={tab.title} hidden={String(index) !== chosen} tabIndex={0} className="min-w-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-focus">
          <UiNode id={tab.child} scope={scope} at={at} />
        </div>
      ))}
    </div>
  );
}

function UiModal({ id, scope, at }: Place) {
  const component = at.components.get(id)!;
  const trigger = String(component.trigger);
  const [open, setOpen] = useState(false);
  const button = at.components.get(trigger);
  const inside: Tap = {
    ...at,
    tap: (componentId, where) => {
      const went = at.tap(componentId, where);
      if (went) setOpen(false);
      return went;
    },
  };
  useEffect(() => {
    if (!open) return;
    // a browser's default for a press on the scrim blurs whatever the closing dialog handed focus back to
    const keepFocusOnScrimPress = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-modal-scrim]")) event.preventDefault();
    };
    document.addEventListener("mousedown", keepFocusOnScrimPress, true);
    return () => document.removeEventListener("mousedown", keepFocusOnScrimPress, true);
  }, [open]);
  return (
    <>
      <UiNode id={trigger} scope={scope} at={at} opens={() => setOpen(true)} />
      <AnimatePresence>{open && (
        <GrokDialog key="modal" title={button ? uiButtonLabel(at.card, button, scope) : ""} onClose={() => setOpen(false)}>
          <div data-ui-component={id} className="flex min-w-0 flex-col px-2.5 pb-2 text-[14px] leading-5">
            <UiNode id={String(component.content)} scope={scope} at={inside} />
          </div>
        </GrokDialog>
      )}</AnimatePresence>
    </>
  );
}

const STEP = "disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent";

function UiCarousel({ id, scope, at }: Place) {
  const component = at.components.get(id)!;
  const slides = uiChildren(component, scope, at.card.dataModel);
  const [shown, setShown] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const current = Math.min(shown, Math.max(0, slides.length - 1));
  const go = (index: number) => {
    const next = Math.max(0, Math.min(slides.length - 1, index));
    setShown(next);
    const slide = track.current?.children[next];
    if (slide instanceof HTMLElement) track.current!.scrollTo({ left: slide.offsetLeft, behavior: "smooth" });
  };
  const follow = () => {
    const box = track.current;
    if (!box) return;
    const offsets = [...box.children].map((slide) => Math.abs((slide as HTMLElement).offsetLeft - box.scrollLeft));
    setShown(offsets.indexOf(Math.min(...offsets)));
  };
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || (event.target as Element).closest("input, textarea, select, [contenteditable], [role='tablist']")) return;
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    go(current + step);
  };
  return (
    <div data-ui-component={id} role="region" aria-roledescription={t("uiCard.carousel.role")} aria-label={uiAccessibleLabel(component)} style={weighted(component)} onKeyDown={keys} className="flex min-w-0 flex-col gap-2.5">
      <div ref={track} data-carousel-track="" tabIndex={0} onScroll={follow} className="relative flex snap-x snap-mandatory gap-3 overflow-x-auto rounded-2xl outline-none [scrollbar-width:none] focus-visible:ring-2 focus-visible:ring-focus [&::-webkit-scrollbar]:hidden">
        {slides.map((slide, index) => (
          <div key={`${slide.id}-${slide.scope.path}-${index}`} role="group" aria-roledescription={t("uiCard.carousel.slideRole")} aria-label={t("uiCard.carousel.slide", { index: index + 1, count: slides.length })} className="flex min-w-0 shrink-0 basis-4/5 snap-start flex-col">
            <UiNode id={slide.id} scope={slide.scope} at={at} />
          </div>
        ))}
      </div>
      {slides.length > 1 && (
        <div className="flex items-center justify-between">
          <button type="button" aria-label={t("uiCard.carousel.previous")} disabled={current === 0} onClick={() => go(current - 1)} className={cn(formCloseCls, STEP)}>
            <ChevronLeft aria-hidden="true" size={16} />
          </button>
          <div className="flex">
            {slides.map((_, index) => (
              <button key={index} type="button" aria-label={t("uiCard.carousel.show", { index: index + 1 })} aria-current={index === current || undefined} onClick={() => go(index)} className="flex size-6 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
                <span className={cn("size-1.5 rounded-full", index === current ? "bg-ink" : "bg-ink/20")} />
              </button>
            ))}
          </div>
          <button type="button" aria-label={t("uiCard.carousel.next")} disabled={current === slides.length - 1} onClick={() => go(current + 1)} className={cn(formCloseCls, STEP)}>
            <ChevronRight aria-hidden="true" size={16} />
          </button>
        </div>
      )}
    </div>
  );
}

export function UiCardMessage({ botId, threadId, message }: { botId: string; threadId?: string; message: Message }) {
  const [refusal, setRefusal] = useState<{ version: number; text: string }>();
  if (!message.ui) return null;
  const notice = refusal?.version === message.ui.version ? refusal.text : undefined;
  return <UiCard key={message.ui.version} botId={botId} threadId={threadId} messageId={message.id} card={message.ui} name={message.text?.split("\n")[0]} notice={notice} onStale={setRefusal} />;
}

const SAVE_AFTER_MS = 400;

type Entry = { componentId: string; scope: UiScope; value: JsonValue };

const latestCard = (error: unknown): Message | undefined =>
  error instanceof ApiError && isRecord(error.body?.message) ? error.body.message as unknown as Message : undefined;

const boundPath = (card: UiCardPayload, componentId: string): unknown => {
  const input = card.components.find((component) => component.id === componentId && UI_INPUTS.has(component.component));
  return input && isRecord(input.value) ? input.value["@path"] : undefined;
};

const stillBound = (from: UiCardPayload, to: UiCardPayload, entries: readonly Entry[]) =>
  entries.every(({ componentId }) => boundPath(from, componentId) !== undefined && boundPath(to, componentId) === boundPath(from, componentId));

const entered = (card: UiCardPayload, entries: readonly Entry[]): UiCardPayload => ({
  ...card,
  dataModel: entries.reduce((data, { componentId, scope, value }) => {
    const written = uiInputWrite({ components: card.components, dataModel: data }, { componentId, value, ...(scope.path ? { scope: scope.path } : {}) });
    return written.ok ? written.value : data;
  }, card.dataModel),
});

function UiCard({ botId, threadId, messageId, card: stored, name, notice, onStale }: {
  botId: string; threadId?: string; messageId: string; card: UiCardPayload; name?: string; notice?: string; onStale(refusal: { version: number; text: string }): void;
}) {
  const { state, dispatch } = useStore();
  const bot = state.bots?.find((candidate) => candidate.id === botId);
  const botBusy = Boolean(bot && currentTaskBot(bot, threadId).busy);
  const components = useMemo(() => new Map(stored.components.map((component) => [component.id, component])), [stored.components]);
  const [dataModel, setDataModel] = useState(stored.dataModel);
  const card = useMemo(() => ({ ...stored, dataModel }), [stored, dataModel]);
  const uid = useId();
  const [pending, setPending] = useState<string>();
  const [accepted, setAccepted] = useState(false);
  const [problem, setProblem] = useState(notice);
  const [imagesAllowed, setImagesAllowed] = useState(false);
  const sending = useRef(false);
  const turnSeen = useRef(false);
  const mounted = useRef(true);
  const unsaved = useRef(new Map<string, Entry>());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saved = useRef<Promise<string | undefined>>(Promise.resolve(undefined));

  const owner = threadId ?? bot?.threadId;
  const failed = (error: unknown) => {
    const latest = latestCard(error);
    const refused = typeof (error as { status?: unknown } | null)?.status === "number";
    const failure = refused && error instanceof Error && error.message ? friendlyError(error) : t("widget.sendFailed");
    if (latest?.ui && owner) {
      onStale({ version: latest.ui.version, text: failure });
      dispatch({ type: "messagePatched", threadId: owner, message: latest });
    }
    return failure;
  };

  const save = () => {
    clearTimeout(timer.current);
    const entries = [...unsaved.current.values()];
    unsaved.current.clear();
    const write = ({ componentId, scope, value }: Entry, version: number) => api(`/api/bots/${botId}/ui-input`, {
      method: "POST",
      body: JSON.stringify({ threadId, uiInput: { messageId, componentId, version, value, ...(scope.path ? { scope: scope.path } : {}) } }),
    });
    saved.current = saved.current.then(async () => {
      let rebased: { message: Message; ui: UiCardPayload; entries: Entry[] } | undefined;
      for (const [index, entry] of entries.entries()) {
        try {
          await write(entry, rebased?.ui.version ?? stored.version);
        } catch (error) {
          const latest = latestCard(error);
          const rest = entries.slice(index);
          if (rebased || !latest?.ui || !stillBound(stored, latest.ui, rest)) return failed(error);
          rebased = { message: latest, ui: latest.ui, entries: rest };
          try {
            await write(entry, latest.ui.version);
          } catch (again) {
            return failed(again);
          }
        }
      }
      if (rebased && owner) dispatch({ type: "messagePatched", threadId: owner, message: { ...rebased.message, ui: entered(rebased.ui, rebased.entries) } });
      return undefined;
    });
    void saved.current.then((failure) => { if (failure && mounted.current) setProblem(failure); });
    return saved.current;
  };
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (unsaved.current.size) void saveRef.current();
    };
  }, []);

  const enter = (componentId: string, scope: UiScope, value: JsonValue) => {
    setProblem(undefined);
    setDataModel((data) => {
      const written = uiInputWrite({ components: stored.components, dataModel: data }, { componentId, value, ...(scope.path ? { scope: scope.path } : {}) });
      return written.ok ? written.value : data;
    });
    unsaved.current.set(`${componentId}@${scope.path}`, { componentId, scope, value });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), SAVE_AFTER_MS);
  };
  useEffect(() => {
    if (pending === undefined) return;
    if (botBusy) turnSeen.current = true;
    else if (accepted && turnSeen.current) {
      setPending(undefined);
      setAccepted(false);
    }
  }, [botBusy, pending, accepted]);

  const tap = (componentId: string, scope: UiScope) => {
    if (sending.current) return false;
    const button = components.get(componentId)!;
    const unmet = uiFailedCheck(card, button, scope);
    setProblem(unmet && (unmet.message ?? t("uiCard.checkFailed")));
    if (unmet) return false;
    const link = uiButtonLink(card, button, scope);
    if (link) {
      if ("opens" in link) void openExternalLink(link.opens);
      return true;
    }
    sending.current = true;
    turnSeen.current = false;
    setPending(tapKey(componentId, scope));
    void save().then((saveFailure) => saveFailure ?? api(`/api/bots/${botId}/messages`, {
      method: "POST",
      body: JSON.stringify({ threadId, sendId: randomUuid(), uiAction: { messageId, componentId, version: card.version, ...(scope.path ? { scope: scope.path } : {}) } }),
    }).then(() => undefined, failed)).then((failure) => {
      sending.current = false;
      if (!mounted.current) return;
      if (failure === undefined) {
        setAccepted(true);
        return;
      }
      setPending(undefined);
      setProblem(failure);
    });
    return true;
  };

  const root = components.get("root");
  const body = root?.component === "Card" ? uiChildIds(root)[0] ?? "root" : "root";
  return (
    <div role="group" aria-label={name || t("widget.aria.card")} aria-busy={pending !== undefined || undefined} data-ui-card={messageId} className="@container/uicard -mt-1 w-full max-w-[560px] text-start">
      <div className={SURFACE}>
        <div className="flex min-w-0 flex-col p-4">
          <UiNode id={body} scope={UI_ROOT_SCOPE} at={{ components, card, pending, tap, imagesAllowed, allowImages: () => setImagesAllowed(true), uid, enter }} />
        </div>
        {problem && (
          <div role="alert" className="mx-4 flex items-start gap-2 pb-3.5 text-[13px] leading-[18px] text-danger">
            <CircleAlert aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
            <span dir="auto" className="min-w-0 break-words">{problem}</span>
          </div>
        )}
      </div>
      <span role="status" className="sr-only">{pending !== undefined ? t("widget.sending") : ""}</span>
    </div>
  );
}
