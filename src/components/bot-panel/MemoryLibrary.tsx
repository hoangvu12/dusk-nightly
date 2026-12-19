import { Fragment, useState, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";

import { cn } from "@/lib/cn";
import { activeLocale, t, tPreferred } from "@/lib/i18n";
import {
  libraryGroups, type DigestPeriod, type DigestView, type LibraryFactView, type LibraryGroup, type LibraryGroupId,
  type LibraryImportReport, type NewFact, type WorldKind,
} from "@/lib/memory-library";
import type { LocaleKey } from "@/locales";
import { openThread, useStore, type Bot } from "@/state/store";
import { askConfirm } from "../ConfirmDialog";
import { Icon } from "../Icon";
import { Card, FormDialog, FormField, NavRow, NoteRow, rowCls } from "../ListRows";
import { SettingsSelect } from "../SettingsSelect";
import { RowIconButton, smallButtonCls, textAreaCls, textFieldCls } from "../ui/GrokDialog";
import { DELETE_UNDO_MS } from "../ui/Toast";
import { ArtState } from "../ui/Art";
import { UndoToast } from "../bot-access/ShareBotButton";
import { MemoryReadError, Segmented } from "./rows";
import { useDigests, useLibrarySearch, type MemoryLibraryState } from "./use-memory-library";

const LABEL_MAX = 60;

const clipped = (text: string) => text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1).trimEnd()}…` : text;

function forgetLabel(text: string): string {
  return tPreferred("botPanel.memory.forgetNote", "botPanel.memory.forget", { note: clipped(text) });
}

const GROUP_TITLE: Record<LibraryGroupId, LocaleKey> = {
  rules: "botPanel.memory.group.rules",
  about: "botPanel.memory.group.about",
  people: "botPanel.memory.group.people",
  places: "botPanel.memory.group.places",
  organizations: "botPanel.memory.group.organizations",
  workstreams: "botPanel.memory.group.workstreams",
  earlier: "botPanel.memory.group.earlier",
  journal: "botPanel.memory.group.journal",
};

function groupHint(group: LibraryGroup, botName: string): string {
  if (group.readOnly) return t("botPanel.memory.readOnly", { name: botName });
  if (group.id === "about") return t("botPanel.memory.aboutEveryTurn");
  return group.everyTurn ? t("botPanel.memory.everyTurn", { name: botName }) : t("botPanel.memory.searchable", { name: botName });
}

function learnedOn(at: number): string {
  const date = new Date(at);
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  if (date.getFullYear() !== new Date().getFullYear()) options.year = "numeric";
  return date.toLocaleDateString(activeLocale(), options);
}

function FactRow({ fact, writer, action }: { fact: LibraryFactView; writer?: boolean; action?: ReactNode }) {
  return (
    <div data-memory-fact={fact.id} className={cn(rowCls, "group/row py-0.5 pr-0.5")}>
      <div className="min-w-0 flex-1 py-1">
        <div className="text-[13px] leading-[18px] tracking-[0.015em] text-pretty text-ink [overflow-wrap:anywhere]">{fact.text}</div>
        <div className="flex flex-wrap gap-x-3 text-[12px] leading-4 text-ink-secondary">
          <span>{learnedOn(fact.learnedAt)}</span>
          {writer && <span>{fact.writerName ? t("botPanel.memory.savedBy", { name: fact.writerName }) : t("botPanel.memory.savedByYou")}</span>}
        </div>
      </div>
      {action}
    </div>
  );
}

function NameLabel({ name }: { name: string }) {
  return <div className="-mb-2 px-2 pt-2.5 text-[12px] font-medium leading-4 text-ink-secondary">{name}</div>;
}

function FactList({ facts, named, writer, editable, library }: {
  facts: readonly LibraryFactView[];
  named?: boolean;
  writer?: boolean;
  editable: boolean;
  library: MemoryLibraryState;
}) {
  return facts.map((fact, index) => (
    <Fragment key={fact.id}>
      {named && fact.name && fact.name !== facts[index - 1]?.name && <NameLabel name={fact.name} />}
      <FactRow fact={fact} writer={writer} action={editable && (
        <RowIconButton reveal icon="trash" data-modal-action="forget" label={forgetLabel(fact.text)} disabled={library.working} onClick={() => void library.forget(fact)} />
      )} />
    </Fragment>
  ));
}

const LEGACY_TYPES = new Set(["profile", "journal"]);

function SearchField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="flex h-8 items-center gap-2 rounded-[10px] bg-ink/[0.04] ps-[9px] pe-1 text-ink-secondary">
      <Icon name="search" size={14} />
      <input type="search" value={value} onChange={(event) => onChange(event.target.value)} aria-label={t("botPanel.memory.search")} placeholder={t("botPanel.memory.search")}
        className="h-full min-w-0 flex-1 border-0! bg-transparent p-0 text-[13px] leading-[18px] text-ink outline-none placeholder:text-ink-secondary [&::-webkit-search-cancel-button]:hidden" />
      {value && <RowIconButton icon="close" label={t("botPanel.memory.clearSearch")} onClick={() => onChange("")} />}
    </label>
  );
}

function SearchResults({ bot, query, library, editable, onClear }: { bot: Bot; query: string; library: MemoryLibraryState; editable: boolean; onClear: () => void }) {
  const { facts, failed } = useLibrarySearch(bot.id, query, library.view);
  return (
    <Card data-sheet-group="memory-search">
      {failed ? <NoteRow tone="warn">{t("botPanel.memory.searchFailed")}</NoteRow>
        : facts === null ? <NoteRow>{t("botPanel.ui.commonChecking")}</NoteRow>
          : facts.length === 0 ? (
            <div className={rowCls}>
              <div className="min-w-0 flex-1 text-[13px] leading-[18px] text-ink-secondary">{t("botPanel.memory.noMatch", { query: query.trim() })}</div>
              <button type="button" className={smallButtonCls} onClick={onClear}>{t("botPanel.memory.clearSearch")}</button>
            </div>
          ) : facts.map((fact) => (
            <FactRow key={fact.id} fact={fact} writer={fact.type === "user_profile"} action={editable && !LEGACY_TYPES.has(fact.type) && (
              <RowIconButton reveal icon="trash" data-modal-action="forget" label={forgetLabel(fact.text)} disabled={library.working} onClick={() => void library.forget(fact)} />
            )} />
          ))}
    </Card>
  );
}

function ReviewCard({ bot, facts, library, editable }: { bot: Bot; facts: readonly LibraryFactView[]; library: MemoryLibraryState; editable: boolean }) {
  return (
    <Card data-sheet-group="memory-review" label={t("botPanel.memory.review")} footnote={t("botPanel.memory.reviewHint", { name: bot.name })}>
      {facts.map((fact) => (
        <FactRow key={fact.id} fact={fact} action={editable && (
          <div className="flex shrink-0 gap-1">
            <button type="button" data-modal-action="keep" className={smallButtonCls} disabled={library.working} aria-label={t("botPanel.memory.keepLine", { note: clipped(fact.text) })} onClick={() => void library.keep(fact)}>{t("botPanel.memory.keep")}</button>
            <button type="button" data-modal-action="remove" className={smallButtonCls} disabled={library.working} aria-label={t("botPanel.memory.removeLine", { note: clipped(fact.text) })} onClick={() => void library.remove(fact)}>{t("botPanel.memory.remove")}</button>
          </div>
        )} />
      ))}
    </Card>
  );
}

const PERIODS: readonly DigestPeriod[] = ["day", "week", "month"];

function localDay(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!);
}

function digestHeading(digest: DigestView): string {
  const start = localDay(digest.start), end = localDay(digest.end);
  if (digest.period === "month") return start.toLocaleDateString(activeLocale(), { month: "long", year: "numeric" });
  if (digest.period === "day") return start.toLocaleDateString(activeLocale(), { weekday: "short", month: "short", day: "numeric" });
  return new Intl.DateTimeFormat(activeLocale(), { month: "short", day: "numeric" }).formatRange(start, end);
}

function UpdatesCard({ bot }: { bot: Bot }) {
  const [period, setPeriod] = useState<DigestPeriod>("day");
  const { digests, failed } = useDigests(bot.id, period);
  const { state, dispatch } = useStore();
  const labels: Record<DigestPeriod, string> = { day: t("botPanel.memory.period.day"), week: t("botPanel.memory.period.week"), month: t("botPanel.memory.period.month") };
  return (
    <Card data-sheet-group="memory-updates" label={t("botPanel.memory.updates")}
      action={<Segmented compact label={t("botPanel.memory.updates")} attr="data-memory-period" value={period} onChange={setPeriod} options={PERIODS.map((value) => ({ value, label: labels[value] }))} />}>
      {failed ? <NoteRow tone="warn">{t("botPanel.memory.updatesFailed")}</NoteRow>
        : digests === null ? <NoteRow>{t("botPanel.ui.commonChecking")}</NoteRow>
          : digests.length === 0 ? <NoteRow>{t("botPanel.memory.updatesEmpty")}</NoteRow>
            : digests.map((digest) => (
              <section key={`${digest.start}:${digest.end}`} data-memory-digest={digest.start}>
                <NameLabel name={digestHeading(digest)} />
                <ul className="m-0 flex list-none flex-col p-0">
                  {digest.spans.map((span, index) => (
                    <li key={index}>
                      {span.threadId ? (
                        <button type="button" data-memory-update-link={span.threadId} onClick={() => openThread(dispatch, { botId: bot.id, threadId: span.threadId! }, state)}
                          className={cn(rowCls, "w-full cursor-pointer text-left text-[13px] leading-[18px] text-ink hover:bg-ink/[0.035] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus")}>
                          <span className="min-w-0 flex-1 text-pretty">{span.text}</span>
                          <Icon name="chevron-right" size={12} className="shrink-0 text-ink-tertiary rtl:-scale-x-100" />
                        </button>
                      ) : <div className={cn(rowCls, "text-[13px] leading-[18px] text-ink")}>{span.text}</div>}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
    </Card>
  );
}

function importedNote(report: LibraryImportReport): string {
  return t("botPanel.memory.imported", {
    mapped: report.mapped, history: report.history, quarantined: report.quarantined, skipped: report.skipped, duplicates: report.duplicates,
  });
}

function LibrarySourceCard({ bot, library, editable }: { bot: Bot; library: MemoryLibraryState; editable: boolean }) {
  const view = library.view!;
  if (view.rolledBack) {
    return (
      <Card data-sheet-group="memory-source" footnote={t("botPanel.memory.rolledBack", { name: bot.name })}>
        <NavRow data-sheet-row="memory-import" drill={false} disabled={!editable || library.working} title={t("botPanel.memory.bringBack")} onClick={() => void library.bringBack()} />
      </Card>
    );
  }
  if (!view.imported) return null;
  const useOldFiles = async () => {
    const sure = await askConfirm({
      title: t("botPanel.memory.useOldTitle"),
      body: t("botPanel.memory.useOldBody", { name: bot.name }),
      confirmLabel: t("botPanel.memory.useOldConfirm"),
      tone: "neutral",
    });
    if (sure) await library.rollBack();
  };
  return (
    <Card data-sheet-group="memory-source" footnote={importedNote(view.imported)}>
      <NavRow data-sheet-row="memory-rollback" drill={false} disabled={!editable || library.working} title={t("botPanel.memory.useOldFiles")} onClick={() => void useOldFiles()} />
    </Card>
  );
}

type AddChoice = "behavior" | WorldKind | "workstream" | "user_profile";

const ADD_CHOICES: readonly AddChoice[] = ["behavior", "person", "place", "organization", "workstream", "user_profile"];

function newFact(choice: AddChoice, fact: string, name: string): NewFact {
  if (choice === "behavior" || choice === "user_profile") return { type: choice, fact };
  if (choice === "workstream") return { type: choice, fact, meta: { name } };
  return { type: "world", fact, meta: { kind: choice, name } };
}

function AddFactDialog({ bot, library, shared, onClose }: { bot: Bot; library: MemoryLibraryState; shared: boolean; onClose: () => void }) {
  const [choice, setChoice] = useState<AddChoice>("behavior");
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const named = choice !== "behavior" && choice !== "user_profile";
  const choices = ADD_CHOICES.filter((value) => shared || value !== "user_profile");
  const save = async () => {
    const problem = await library.add(newFact(choice, text.trim(), name.trim()));
    if (problem) setError(problem);
    else onClose();
  };
  return (
    <FormDialog
      data-panel-modal="memory-add"
      title={t("botPanel.memory.add")}
      saveLabel={t("common.add")}
      canSave={Boolean(text.trim()) && (!named || Boolean(name.trim()))}
      busy={library.working}
      error={error}
      onSave={save}
      onClose={onClose}
    >
      <FormField label={t("botPanel.memory.addKind")}>
        <SettingsSelect value={choice} aria-label={t("botPanel.memory.addKind")} data-settings-select="memory-add-kind"
          onChange={(event) => setChoice(event.target.value as AddChoice)}
          options={choices.map((value) => ({ value, label: t(`botPanel.memory.kind.${value}`) }))} />
      </FormField>
      {named && (
        <FormField label={t("botPanel.memory.addName")}>
          <input data-panel-form="memory-add-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} className={cn(textFieldCls, "bg-ink/[0.04]")} />
        </FormField>
      )}
      <FormField label={t("botPanel.memory.addFact", { name: bot.name })}>
        <textarea data-autofocus data-panel-form="memory-add" rows={3} maxLength={1_000} value={text} onChange={(event) => setText(event.target.value)} className={cn(textAreaCls, "bg-ink/[0.04]")} />
      </FormField>
      {named && <p className="m-0 px-3 text-[12px] leading-4 text-ink-secondary">{t("botPanel.memory.addNameHint")}</p>}
    </FormDialog>
  );
}

export function MemoryLibrary({ bot, library }: { bot: Bot; library: MemoryLibraryState }) {
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const editable = bot.yourAccess !== "view";
  const { view, readFailed, reload, error, forgotten, settleForgotten } = library;
  const shared = !useStore().state.config?.team;

  if (!view) {
    return <Card data-sheet-group="memory">{readFailed ? <MemoryReadError readAgain={reload} /> : <NoteRow>{t("botPanel.ui.commonChecking")}</NoteRow>}</Card>;
  }
  const groups = libraryGroups(view);
  const hints = groups.map((group) => groupHint(group, bot.name));
  return (
    <>
      {readFailed && <Card><MemoryReadError readAgain={reload} /></Card>}
      {view.review.length > 0 && <ReviewCard bot={bot} facts={view.review} library={library} editable={editable} />}
      <Card data-sheet-group="memory-find">
        <div className="p-1"><SearchField value={query} onChange={setQuery} /></div>
        {editable && <NavRow data-sheet-row="add-note" title={t("botPanel.memory.add")} onClick={() => setAdding(true)} />}
      </Card>
      {query.trim() ? <SearchResults bot={bot} query={query} library={library} editable={editable} onClear={() => setQuery("")} />
        : groups.length === 0 ? (
          <Card data-sheet-group="memory">
            <ArtState data-art-state="memory" art="notebook" title={t("empty.memory.title")} className="py-6">{t("empty.memory.hint", { name: bot.name })}</ArtState>
          </Card>
        ) : groups.map((group, index) => (
          <Card key={group.id} data-sheet-group={`memory-${group.id}`} label={t(GROUP_TITLE[group.id])}
            footnote={hints[index] === hints[index + 1] ? undefined : hints[index]}>
            <FactList facts={group.facts} named={group.id !== "rules" && group.id !== "about"} writer={group.id === "about"} editable={editable && !group.readOnly} library={library} />
          </Card>
        ))}
      {error && <Card><NoteRow tone="warn">{error}</NoteRow></Card>}
      <UpdatesCard bot={bot} />
      <LibrarySourceCard bot={bot} library={library} editable={editable} />
      <AnimatePresence>{adding && <AddFactDialog key="memory-add" bot={bot} library={library} shared={shared} onClose={() => setAdding(false)} />}</AnimatePresence>
      {forgotten && <UndoToast key={forgotten.id} text={t("botPanel.memory.forgotten")} failedText={t("botPanel.memory.undoFailed")}
        timeoutMs={DELETE_UNDO_MS} onUndo={forgotten.restore} onDone={settleForgotten} />}
    </>
  );
}
