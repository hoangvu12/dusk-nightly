import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { pruneRetiredFacts } from "./memory-facts.ts";
import { SAME_FACT } from "./memory-recall.ts";
import { UNVERIFIED_MAX_BYTES, UNVERIFIED_TOPIC } from "./memory-forget.ts";
import { cosine, embedderReady, embedPassages } from "./memory-embed.ts";
import { MERGE_ENTRIES, mergedLine, mergeLoser, mergePairs, mergePrompt, parseMerge, type MergeItem, type MergePair } from "./memory-merge.ts";
import { DREAM_FIRST_LOOKBACK_MS, DREAM_MIN_CONVERSATIONS, dreamPrompt, parseDream, type DreamConversation } from "./memory-dream.ts";
import { isExpired, parseMemoryEntries } from "./memory-entries.ts";
import { applyNotebookChange, consolidatePrompt, parseConsolidation, parseGeneral, planConsolidation, recordGeneralHistory, PROMPT_LINES, type NotebookLine } from "./general-memory.ts";
import { dropLearnedLines } from "./profile-learned.ts";
import { recordMemoryChange, rotateMemoryJournal } from "./memory-journal.ts";
import { applyTidy, contradictionBudget, contradictionCandidates, contradictionPrompt, parseContradictions, planChanges, planTidy, type Contradiction } from "./memory-tidy.ts";
import { appendMemoryArchive, ARCHIVE_TOPIC, compactMemoryTopic, ensureWorkspace, foldOldLogs, isArchiveTopic, listMemoryTopics, memoryDate, readMemoryText, workspaceDir, writeMemoryFile, writeMemoryTopic } from "./workspace.ts";

export { dreamConversations } from "./memory-dream.ts";

export const MODEL_TIMEOUT_MS = 60_000;
export const DREAM_TIMEOUT_MS = 180_000;
export const MAX_TOPIC_CHECKS = 4;
export const TIDY_CHECK_MS = 10 * 60_000;
export const MIN_ENTRIES_FOR_CONTRADICTIONS = 5;
const ARCHIVE_PATH = `memory/${ARCHIVE_TOPIC}`;
export const TOPIC_MAX_BYTES = 64 * 1024;
/** Two entries of one topic this alike, yet not the same fact, are worth a contradiction check first. */
const LIKELY_CONFLICT = 0.8;
/** Rows of facts deleted by hand are kept this long, then dropped from the store. */
export const RETIRED_FACTS_KEEP_MS = 180 * 24 * 60 * 60_000;
const CONFLICT_SCAN_TOPICS = 40;
const CONFLICT_SCAN_ENTRIES = 60;

export interface UpkeepEngine {
  generateText?: (prompt: string, options?: { signal?: AbortSignal }) => Promise<string>;
}

export interface UpkeepBot {
  id: string;
  name: string;
  memoryUpkeep?: boolean;
  memoryEnabled?: boolean;
}

export function upkeepEnabled(bot: Pick<UpkeepBot, "memoryUpkeep" | "memoryEnabled"> | undefined): bot is UpkeepBot {
  return Boolean(bot) && bot!.memoryUpkeep !== false && bot!.memoryEnabled !== false;
}

export interface UpkeepDeps {
  bots: () => readonly UpkeepBot[];
  bot: (id: string) => UpkeepBot | undefined;
  engine: (botId: string) => UpkeepEngine | null;
  busy: (botId: string) => boolean;
  /** The one general memory every bot reads (About me), where there is one person to keep it for: absent on a Team Cloud,
   * where each person's About me is their own. */
  general?: { read(): string; write(text: string): void; changed(): void };
  /** The person's chats with a bot since a time, for a dream; without it a bot cannot dream. */
  conversations?: (botId: string, since: number) => DreamConversation[];
  /** The one bot that dreams tonight, if any: its ideas go into the person's brief. */
  dreamer?: () => string | undefined;
  tidyHour: () => number;
  writing?: <T>(botId: string, write: () => T) => T;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface TidyReport {
  at: number;
  expired: number;
  duplicates: number;
  superseded: number;
  deferred: number;
  /** Lines struck through as the same fact as another line. */
  merged?: number;
  contradictionsChecked: boolean;
  topicChecks?: number;
  topicsDeferred?: number;
  note?: string;
}

export interface GeneralReport {
  at: number;
  /** Lines taken out of general memory (duplicates, replaced, trimmed); each is in the history. */
  removed: number;
  /** Bot notes removed as copies of general memory, or struck through as replaced by it. */
  notes: number;
  note?: string;
}

export interface DreamReport {
  at: number;
  conversations: number;
  ideas: string[];
  note?: string;
}

interface UpkeepState {
  general?: { last?: GeneralReport };
  bots: Record<string, {
    lastTidy?: TidyReport;
    topicCursor?: string;
    lastDream?: DreamReport;
    /** The last time a dream's model call answered: the next dream reads the chats after it. */
    dreamedTo?: number;
  }>;
}
function statePath(): string {
  return join(DATA_DIR, "memory-upkeep.json");
}

function loadState(): UpkeepState {
  try {
    const parsed = JSON.parse(readFileSync(statePath(), "utf8")) as UpkeepState;
    return parsed && typeof parsed.bots === "object" && parsed.bots ? parsed : { bots: {} };
  } catch {
    return { bots: {} };
  }
}

/** Answers whether the file on disk is now current; a failed write stays pending for the next flush. */
function saveState(state: UpkeepState): boolean {
  try {
    mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    writeFileAtomic(statePath(), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

function readRaw(botId: string, relative: string): string | null {
  try {
    return readMemoryText(join(workspaceDir(botId), relative));
  } catch {
    return null;
  }
}

async function askModel(engine: UpkeepEngine, prompt: string, timeoutMs = MODEL_TIMEOUT_MS): Promise<string | null> {
  if (!engine.generateText) return null;
  const expiry = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new DOMException("The background model call timed out.", "TimeoutError");
      expiry.abort(error);
      reject(error);
    }, timeoutMs);
    timer.unref?.();
  });
  try {
    const answer = await Promise.race([engine.generateText(prompt, { signal: expiry.signal }), expired]);
    return typeof answer === "string" ? answer : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** A dream's ideas are offered until the next day's dream; older ones are dropped. */
export const IDEAS_FOR_MS = 24 * 60 * 60_000;
export const NO_DREAM_ENGINE = "This bot's engine cannot make the background model call a dream uses.";
export const NO_TEXT_ENGINE = "This bot's engine cannot make the quick background model call upkeep uses, so only expired notes and exact duplicates are tidied.";

export interface MemoryUpkeep {
  forgetBot(botId: string): void;
  tidy(botId: string): Promise<TidyReport>;
  dream(botId: string): Promise<DreamReport>;
  /** The last dream's ideas while they are fresh, with how many chats it read. */
  ideas(botId: string): { ideas: string[]; conversations: number };
  status(botId: string): { lastTidy?: TidyReport; lastDream?: DreamReport; modelSteps: boolean };
  consolidateGeneral(): Promise<GeneralReport>;
  generalStatus(): { last?: GeneralReport };
  tick(): Promise<void>;
  start(): void;
  stop(): void;
  pause(): void;
  resume(): void;
  idle(): Promise<void>;
}
export function createMemoryUpkeep(deps: UpkeepDeps): MemoryUpkeep {
  const now = () => deps.now?.() ?? new Date();
  const log = (line: string) => deps.log?.(line);
  const inflight = new Set<Promise<unknown>>();
  const tidying = new Map<string, Promise<TidyReport>>();
  const dreaming = new Map<string, { generation: number; promise: Promise<DreamReport> }>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let first: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  let paused = false;
  const cancelled = (started: number) => started !== generation || paused;

  // The reports this process knows about: read once, written when the batch that recorded them ends,
  // so a tick over a large workspace writes once however many bots it touches.
  let known: UpkeepState | null = null;
  let unsaved = false;
  const open: { dirty: boolean }[] = [];

  const loaded = (): UpkeepState => (known ??= loadState());

  function flush(): void {
    if (!unsaved || !known) return;
    if (!saveState(known)) return;
    unsaved = false;
    for (const batch of open) batch.dirty = false;
  }

  /** One write for everything recorded inside `work`, however many bots it touches. */
  function batched<T>(work: () => Promise<T>): Promise<T> {
    const batch = { dirty: false };
    open.push(batch);
    const end = () => {
      const at = open.lastIndexOf(batch);
      if (at >= 0) open.splice(at, 1);
      if (batch.dirty && !open.length) flush();
    };
    let promise: Promise<T>;
    try {
      promise = work();
    } catch (error) {
      end();
      throw error;
    }
    return promise.finally(end);
  }

  const record = (botId: string, patch: { lastTidy?: TidyReport; topicCursor?: string; lastDream?: DreamReport; dreamedTo?: number }) => {
    if (!deps.bot(botId)) return;
    const state = loaded();
    state.bots[botId] = { ...state.bots[botId], ...patch };
    unsaved = true;
    if (!open.length) {
      flush();
      return;
    }
    for (const batch of open) batch.dirty = true;
  };

  const track = <T>(promise: Promise<T>): Promise<T> => {
    inflight.add(promise);
    void promise.finally(() => inflight.delete(promise)).catch(() => undefined);
    return promise;
  };

  const writing = deps.writing ?? (<T>(_botId: string, write: () => T): T => write());

  function appendArchive(botId: string, archived: readonly string[]): void {
    const archiveBefore = readRaw(botId, ARCHIVE_PATH);
    appendMemoryArchive(botId, archived);
    recordMemoryChange(botId, { path: ARCHIVE_PATH, actor: "upkeep", via: "tidy", before: archiveBefore, after: readRaw(botId, ARCHIVE_PATH) });
  }

  /** Topics whose live entries hold a close but not identical pair (a changed value often reads like this) go first,
   * so the few contradiction checks a night allows land where they are likely needed; the rest keep the cursor order. */
  async function likelyConflictsFirst<T extends { name: string }>(botId: string, topics: readonly T[], today: string): Promise<T[]> {
    if (!embedderReady() || topics.length <= MAX_TOPIC_CHECKS) return [...topics];
    const scored: Array<{ topic: T; score: number }> = [];
    for (const topic of topics.slice(0, CONFLICT_SCAN_TOPICS)) {
      const bodies = contradictionCandidates(readRaw(botId, `memory/${topic.name}`) ?? "", today).slice(-CONFLICT_SCAN_ENTRIES).map((entry) => entry.body);
      if (bodies.length < 2) continue;
      const vectors = await embedPassages(bodies);
      if (!vectors) return [...topics];
      let score = 0;
      for (let i = 0; i < vectors.length; i++) for (let j = i + 1; j < vectors.length; j++) {
        const sim = cosine(vectors[i]!, vectors[j]!);
        if (sim < SAME_FACT && sim > score) score = sim;
      }
      if (score >= LIKELY_CONFLICT) scored.push({ topic, score });
    }
    const first = scored.sort((a, b) => b.score - a.score).map((item) => item.topic);
    return [...first, ...topics.filter((topic) => !first.includes(topic))];
  }

  /** Every topic under its cap (old and replaced entries into the archive), and old daily logs folded by month. */
  function keepBounded(botId: string, today: string): void {
    for (const topic of listMemoryTopics(botId)) {
      const cap = topic.name === UNVERIFIED_TOPIC ? UNVERIFIED_MAX_BYTES : TOPIC_MAX_BYTES;
      if (isArchiveTopic(topic.name) || topic.bytes <= cap) continue;
      const path = `memory/${topic.name}`;
      const before = readRaw(botId, path);
      const archiveBefore = readRaw(botId, ARCHIVE_PATH);
      if (!compactMemoryTopic(botId, topic.name, cap, today)) continue;
      recordMemoryChange(botId, { path: ARCHIVE_PATH, actor: "upkeep", via: "tidy", before: archiveBefore, after: readRaw(botId, ARCHIVE_PATH) });
      recordMemoryChange(botId, { path, actor: "upkeep", via: "tidy", before, after: readRaw(botId, path) });
    }
    foldOldLogs(botId, today);
  }

  /** The pairs a model confirms state one fact; word-for-word pairs need no confirming. */
  async function confirmedPairs(pairs: readonly MergePair[], engine: UpkeepEngine | null, started: number): Promise<MergePair[]> {
    const exact = pairs.filter((pair) => pair.similarity === 1);
    const unsure = pairs.filter((pair) => pair.similarity < 1);
    if (!unsure.length || !engine?.generateText) return exact;
    const answer = await askModel(engine, mergePrompt(unsure));
    if (answer === null || cancelled(started)) return exact;
    return [...exact, ...parseMerge(answer, unsure.length).map((index) => unsure[index]!)];
  }

  /** Strikes through, as merged, the older line of each near-duplicate pair across MEMORY.md and the topic files. */
  async function mergeNotes(botId: string, engine: UpkeepEngine | null, started: number): Promise<number> {
    const today = memoryDate(now());
    const paths = ["MEMORY.md", ...listMemoryTopics(botId).filter((topic) => !isArchiveTopic(topic.name) && topic.name !== UNVERIFIED_TOPIC).map((topic) => `memory/${topic.name}`)];
    const read = new Map(paths.map((path) => [path, readRaw(botId, path) ?? ""]));
    const items: MergeItem[] = [];
    for (const [where, text] of read) {
      for (const entry of parseMemoryEntries(text)) if (!entry.struck && !isExpired(entry, today)) items.push({ where, line: entry.line, text: entry.body, date: entry.date });
    }
    const recent = items.sort((a, b) => b.date.localeCompare(a.date)).slice(0, MERGE_ENTRIES);
    const pairs = await confirmedPairs(await mergePairs(recent), engine, started);
    if (!pairs.length || cancelled(started) || !upkeepEnabled(deps.bot(botId))) return 0;
    const losers = new Map<string, Set<number>>();
    for (const pair of pairs) {
      const loser = mergeLoser(pair);
      losers.set(loser.where, (losers.get(loser.where) ?? new Set()).add(loser.line));
    }
    let merged = 0;
    for (const [path, lines] of losers) {
      writing(botId, () => {
        const before = readRaw(botId, path) ?? "";
        if (before !== read.get(path)) return;
        const entries = parseMemoryEntries(before);
        const live = entries.filter((entry) => !entry.struck && !isExpired(entry, today)).length;
        const budget = path === "MEMORY.md" ? (live < MIN_ENTRIES_FOR_CONTRADICTIONS ? 0 : contradictionBudget(live)) : Math.max(1, contradictionBudget(live));
        const out = before.split("\n");
        let done = 0;
        for (const entry of entries) {
          if (done >= budget || !lines.has(entry.line) || entry.struck) continue;
          out[entry.line] = mergedLine(entry, today);
          done += 1;
        }
        if (!done) return;
        const after = out.join("\n");
        if (path === "MEMORY.md") writeMemoryFile(botId, after);
        else writeMemoryTopic(botId, path.slice("memory/".length), after);
        recordMemoryChange(botId, { path, actor: "upkeep", via: "merge", before, after: readRaw(botId, path) });
        merged += done;
      });
    }
    if (merged) log(`memory upkeep: merged ${merged} near-duplicate note(s) for ${deps.bot(botId)?.name ?? botId}`);
    return merged;
  }

  async function runTidy(botId: string): Promise<TidyReport> {
    const started = generation;
    const bot = deps.bot(botId);
    const at = now().getTime();
    const today = memoryDate(now());
    const stopped: TidyReport = { at, expired: 0, duplicates: 0, superseded: 0, deferred: 0, contradictionsChecked: false, note: "Memory upkeep is off or paused; no further changes were made." };
    if (cancelled(started) || !upkeepEnabled(bot)) return stopped;
    ensureWorkspace(botId);
    const first = readRaw(botId, "MEMORY.md") ?? "";
    const engine = deps.engine(botId);
    const candidates = contradictionCandidates(first, today);
    let contradictions: Contradiction[] = [];
    let contradictionsChecked = false;
    let note: string | undefined;
    if (!engine?.generateText) note = NO_TEXT_ENGINE;
    else if (candidates.length < MIN_ENTRIES_FOR_CONTRADICTIONS) note = `Contradictions are checked from ${MIN_ENTRIES_FOR_CONTRADICTIONS} notes on.`;
    else {
      const answer = await askModel(engine, contradictionPrompt(candidates));
      if (answer === null) note = "The contradiction check did not answer in time.";
      else {
        contradictions = parseContradictions(answer, candidates.length);
        contradictionsChecked = true;
      }
    }
    if (cancelled(started) || !upkeepEnabled(deps.bot(botId))) return stopped;
    // Re-read after the await: if the notes changed, the model's line numbers are stale.
    const before = readRaw(botId, "MEMORY.md") ?? "";
    if (before !== first && contradictions.length) {
      contradictions = [];
      note = "The notes changed during the check; contradictions wait for the next tidy-up.";
    }
    const plan = planTidy(before, today, contradictions);
    if (planChanges(plan)) {
      const { text, archived } = applyTidy(before, plan, today);
      // The archive is written first: a line is never out of MEMORY.md before it is in the archive.
      writing(botId, () => {
        if (archived.length) appendArchive(botId, archived);
        writeMemoryFile(botId, text);
      });
      recordMemoryChange(botId, { path: "MEMORY.md", actor: "upkeep", via: "tidy", before, after: readRaw(botId, "MEMORY.md") });
    }
    let topicExpired = 0;
    let topicDuplicates = 0;
    let topicSuperseded = 0;
    let topicDeferred = 0;
    let topicChecks = 0;
    let topicsDeferred = 0;
    let topicCursor = loaded().bots[botId]?.topicCursor;
    const deadline = Date.now() + MODEL_TIMEOUT_MS;
    const topics = listMemoryTopics(botId).filter(topic => !isArchiveTopic(topic.name)).sort((a, b) => a.name.localeCompare(b.name));
    const cursorAt = topics.findIndex(topic => topic.name === topicCursor) + 1;
    for (const topic of await likelyConflictsFirst(botId, [...topics.slice(cursorAt), ...topics.slice(0, cursorAt)], today)) {
      const path = `memory/${topic.name}`;
      const topicBefore = readRaw(botId, path);
      if (topicBefore === null) continue;
      const topicCandidates = contradictionCandidates(topicBefore, today);
      let topicContradictions: Contradiction[] = [];
      if (engine?.generateText && topicCandidates.length >= 2) {
        const remaining = deadline - Date.now();
        if (topicChecks >= MAX_TOPIC_CHECKS || remaining <= 0) topicsDeferred++;
        else {
          topicChecks++;
          topicCursor = topic.name;
          const answer = await askModel(engine, contradictionPrompt(topicCandidates), remaining);
          if (cancelled(started) || !upkeepEnabled(deps.bot(botId))) return stopped;
          if (readRaw(botId, path) !== topicBefore) {
            topicsDeferred++;
            continue;
          }
          if (answer !== null) {
            topicContradictions = parseContradictions(answer, topicCandidates.length);
            contradictionsChecked = true;
            if (note?.startsWith("Contradictions are checked from")) note = undefined;
          } else topicsDeferred++;
        }
      }
      const topicPlan = planTidy(topicBefore, today, topicContradictions, 1);
      topicSuperseded += topicPlan.superseded.length;
      topicDeferred += topicPlan.deferred;
      if (!planChanges(topicPlan)) continue;
      const tidied = applyTidy(topicBefore, topicPlan, today);
      writing(botId, () => {
        if (tidied.archived.length) appendArchive(botId, tidied.archived);
        writeMemoryTopic(botId, topic.name, tidied.text);
      });
      recordMemoryChange(botId, { path, actor: "upkeep", via: "tidy", before: topicBefore, after: readRaw(botId, path) });
      topicExpired += topicPlan.expired.length;
      topicDuplicates += topicPlan.duplicates.length;
    }
    if (topicsDeferred) note = [note, `${topicsDeferred} topic checks deferred because of the budget, a timeout or concurrent edits.`].filter(Boolean).join(" ");
    try {
      writing(botId, () => keepBounded(botId, today));
    } catch (error) {
      log(`memory upkeep: could not compact ${botId}'s notes: ${(error as Error).message}`);
    }
    void rotateMemoryJournal(botId).catch((error: unknown) => log(`memory upkeep: could not rotate ${botId}'s journal: ${(error as Error).message}`));
    let merged = 0;
    try {
      merged = await mergeNotes(botId, engine, started);
    } catch (error) {
      log(`memory upkeep: near-duplicate merge failed for ${botId}: ${(error as Error).message}`);
    }
    if (cancelled(started) || !upkeepEnabled(deps.bot(botId))) return stopped;
    const report: TidyReport = {
      at,
      expired: plan.expired.length + topicExpired,
      duplicates: plan.duplicates.length + topicDuplicates,
      superseded: plan.superseded.length + topicSuperseded,
      deferred: plan.deferred + topicDeferred,
      ...(merged ? { merged } : {}),
      contradictionsChecked,
      topicChecks,
      topicsDeferred,
      ...(note ? { note } : {}),
    };
    record(botId, { lastTidy: report, topicCursor });
    if (report.expired || report.duplicates || report.superseded) log(`memory upkeep: tidied ${bot?.name ?? botId}: ${report.expired} expired, ${report.duplicates} duplicate(s), ${report.superseded} contradicted`);
    return report;
  }

  function tidy(botId: string): Promise<TidyReport> {
    const running = tidying.get(botId);
    if (running) return running;
    const promise = track(batched(() => runTidy(botId))).finally(() => tidying.delete(botId));
    tidying.set(botId, promise);
    return promise;
  }

  /** Reads the chats since the last dream that answered; the first one looks back a week. */
  function dreamSince(botId: string, at: number): number {
    return loaded().bots[botId]?.dreamedTo ?? at - DREAM_FIRST_LOOKBACK_MS;
  }


  async function runDream(botId: string): Promise<DreamReport> {
    const started = generation;
    const bot = deps.bot(botId);
    const at = now().getTime();
    const report = (note: string, conversations = 0): DreamReport => ({ at, conversations, ideas: [], note });
    if (cancelled(started) || !upkeepEnabled(bot)) return report("Memory upkeep is off or paused, so nothing was read.");
    if (!deps.conversations) return report("Dreaming is not available here.");
    const engine = deps.engine(botId);
    if (!engine?.generateText) {
      const off = report(NO_DREAM_ENGINE);
      record(botId, { lastDream: off });
      return off;
    }
    const conversations = deps.conversations(botId, dreamSince(botId, at));
    if (conversations.length < DREAM_MIN_CONVERSATIONS) {
      const few = report(`A dream needs at least ${DREAM_MIN_CONVERSATIONS} chats where you wrote since the last one; there ${conversations.length === 1 ? "is 1" : `are ${conversations.length}`}.`, conversations.length);
      record(botId, { lastDream: few });
      return few;
    }
    const answer = await askModel(engine, dreamPrompt({ botName: bot.name, today: memoryDate(now()), conversations }), DREAM_TIMEOUT_MS);
    if (cancelled(started) || !upkeepEnabled(deps.bot(botId))) return report("Memory upkeep was stopped, switched off or paused during the dream.", conversations.length);
    if (answer === null) {
      const late = report("The dream did not answer in time.", conversations.length);
      record(botId, { lastDream: late });
      return late;
    }
    const done: DreamReport = { at, conversations: conversations.length, ideas: parseDream(answer, conversations.length).map((idea) => idea.text) };
    record(botId, { lastDream: done, dreamedTo: at });
    log(`memory upkeep: ${bot.name} (${botId}) dreamt over ${conversations.length} chats: ${done.ideas.length} idea(s)`);
    return done;
  }

  function dream(botId: string): Promise<DreamReport> {
    const started = generation;
    const running = dreaming.get(botId);
    if (running?.generation === started) return running.promise;
    const promise = track(batched(() => runDream(botId))).finally(() => {
      if (dreaming.get(botId)?.promise === promise) dreaming.delete(botId);
    });
    dreaming.set(botId, { generation: started, promise });
    return promise;
  }

  const recordGeneral = (report: GeneralReport) => {
    const state = loaded();
    state.general = { last: report };
    unsaved = true;
    if (!open.length) flush();
    else for (const batch of open) batch.dirty = true;
  };

  /** Up to `limit` notebook lines, shared out across bots in turn so every bot is read; within a bot, the lines most like
   * a general memory line first (when embeddings are ready), else the newest. */
  async function fairNotebookLines(perBot: readonly NotebookLine[][], general: readonly string[], limit: number): Promise<NotebookLine[]> {
    const ranked: NotebookLine[][] = [];
    for (const lines of perBot) {
      const newest = [...lines].sort((a, b) => b.entry.date.localeCompare(a.entry.date) || b.entry.line - a.entry.line);
      let order = newest;
      if (embedderReady() && general.length && newest.length) {
        const vectors = await embedPassages([...newest.map((line) => line.entry.body), ...general]);
        if (vectors) {
          const score = newest.map((_, i) => Math.max(...general.map((__, j) => cosine(vectors[i]!, vectors[newest.length + j]!))));
          order = newest.map((line, i) => ({ line, score: score[i]! })).sort((a, b) => b.score - a.score).map((item) => item.line);
        }
      }
      ranked.push(order);
    }
    const out: NotebookLine[] = [];
    for (let round = 0; out.length < limit && ranked.some((lines) => lines.length > round); round++) {
      for (const lines of ranked) if (lines[round] && out.length < limit) out.push(lines[round]!);
    }
    return out;
  }

  /** Learned About me lines that state one fact twice: the older leaves into the history, at most a third a pass. */
  async function mergeGeneral(general: NonNullable<UpkeepDeps["general"]>, engine: UpkeepEngine | null, started: number): Promise<number> {
    const text = general.read();
    const learned = parseGeneral(text).filter((entry) => entry.learned);
    const items: MergeItem[] = learned.map((entry) => ({ where: "about", line: entry.line, text: entry.fact, date: entry.date ?? "" }));
    const pairs = await confirmedPairs(await mergePairs(items.sort((a, b) => b.date.localeCompare(a.date)).slice(0, MERGE_ENTRIES)), engine, started);
    if (!pairs.length || cancelled(started) || general.read() !== text) return 0;
    const budget = Math.max(learned.length < 6 ? 1 : 0, Math.floor(learned.length / 3));
    const gone = new Set(pairs.map((pair) => mergeLoser(pair).line).slice(0, budget));
    const removed = learned.filter((entry) => gone.has(entry.line));
    if (!removed.length) return 0;
    general.write(text.split("\n").filter((_, index) => !gone.has(index)).join("\n"));
    dropLearnedLines(removed.map((entry) => entry.raw));
    recordGeneralHistory(removed.map((entry) => ({ raw: entry.raw, fact: entry.fact, reason: "duplicate" as const })));
    general.changed();
    return removed.length;
  }

  /** One pass over the general memory and every bot's MEMORY.md, written by one bot's own engine. */
  async function runConsolidation(): Promise<GeneralReport> {
    const started = generation;
    const at = now().getTime();
    const today = memoryDate(now());
    const report = (note?: string, counts?: Partial<GeneralReport>): GeneralReport => ({ at, removed: 0, notes: 0, ...counts, ...(note ? { note } : {}) });
    const general = deps.general;
    if (!general) return report("There is no single general memory here.");
    const bots = deps.bots().filter((bot) => upkeepEnabled(bot));
    const runner = bots.find((bot) => deps.engine(bot.id)?.generateText);
    if (!runner) {
      const done = report(NO_TEXT_ENGINE);
      recordGeneral(done);
      return done;
    }
    let merged = 0;
    try {
      // word-for-word repeats never reach About me, so without embeddings there is nothing to pair
      if (embedderReady()) merged = await mergeGeneral(general, deps.engine(runner.id), started);
    } catch (error) {
      log(`memory upkeep: About me near-duplicate merge failed: ${(error as Error).message}`);
    }
    if (cancelled(started)) return report("upkeep stopped");
    const textBefore = general.read();
    const parsedGeneral = parseGeneral(textBefore);
    const lines = [...parsedGeneral.filter((entry) => !entry.learned), ...parsedGeneral.filter((entry) => entry.learned).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))].slice(0, PROMPT_LINES);
    const before = new Map<string, string>();
    const perBot: NotebookLine[][] = [];
    for (const bot of bots) {
      const text = readRaw(bot.id, "MEMORY.md") ?? "";
      before.set(bot.id, text);
      perBot.push(parseMemoryEntries(text).filter((entry) => !entry.struck && !isExpired(entry, today)).map((entry) => ({ botId: bot.id, botName: bot.name, entry })));
    }
    const notebooks = await fairNotebookLines(perBot, lines.map((entry) => entry.fact), PROMPT_LINES);
    if (lines.filter((entry) => entry.learned).length + notebooks.length < 2) {
      const done = report("Nothing to consolidate yet.");
      recordGeneral(done);
      return done;
    }
    const answer = await askModel(deps.engine(runner.id)!, consolidatePrompt({ general: lines, notebooks, today }));
    if (cancelled(started)) return report("upkeep stopped");
    if (answer === null) {
      const done = report("The consolidation call did not answer in time.");
      recordGeneral(done);
      return done;
    }
    const parsed = parseConsolidation(answer, { general: lines.length, notebooks: notebooks.length });
    if (!parsed) {
      const done = report("The consolidation answer could not be read.");
      recordGeneral(done);
      return done;
    }
    if (general.read() !== textBefore) return report("General memory changed meanwhile; it is consolidated next time.");
    const plan = planConsolidation(lines, notebooks, parsed, { text: textBefore });
    if (plan.text !== textBefore) {
      general.write(plan.text);
      if (plan.removed.length) {
        dropLearnedLines(plan.removed.map((entry) => entry.raw));
        recordGeneralHistory(plan.removed, at);
      }
      general.changed();
    }
    let notes = 0;
    for (const [botId, change] of plan.notebooks) {
      writing(botId, () => {
        const current = readRaw(botId, "MEMORY.md") ?? "";
        if (current !== before.get(botId)) return;
        const next = applyNotebookChange(current, parseMemoryEntries(current), change, today);
        if (next === current) return;
        writeMemoryFile(botId, next);
        recordMemoryChange(botId, { path: "MEMORY.md", actor: "upkeep", via: "general", before: current, after: readRaw(botId, "MEMORY.md") });
        notes += change.drop.size + change.strike.size;
      });
    }
    const done = report(undefined, { removed: plan.removed.length + merged, notes });
    recordGeneral(done);
    if (done.removed || done.notes) log(`memory upkeep: general memory consolidated: ${done.removed} line(s) out (in its history), ${done.notes} bot note(s) tidied`);
    return done;
  }

  let consolidating: Promise<GeneralReport> | null = null;
  function consolidateGeneral(): Promise<GeneralReport> {
    consolidating ??= track(batched(() => runConsolidation())).finally(() => { consolidating = null; });
    return consolidating;
  }

  function generalDue(): boolean {
    const current = now();
    if (!deps.general || current.getHours() < deps.tidyHour()) return false;
    const last = loaded().general?.last?.at;
    return !last || memoryDate(new Date(last)) < memoryDate(current);
  }

  function dreamDue(botId: string): boolean {
    const current = now();
    const saved = loaded().bots[botId];
    if (deps.dreamer?.() !== botId || !deps.conversations || current.getHours() < deps.tidyHour()) return false;
    if (saved?.lastDream && memoryDate(new Date(saved.lastDream.at)) >= memoryDate(current)) return false;
    return deps.conversations(botId, dreamSince(botId, current.getTime())).length >= DREAM_MIN_CONVERSATIONS;
  }

  function due(botId: string): boolean {
    const current = now();
    if (current.getHours() < deps.tidyHour()) return false;
    const last = loaded().bots[botId]?.lastTidy?.at;
    return !last || memoryDate(new Date(last)) < memoryDate(current);
  }

  let prunedOn = "";
  async function tick(): Promise<void> {
    const started = generation;
    if (cancelled(started)) return;
    // One batch: the state file is written once at the end however many bots this tick touches.
    await batched(async () => {
      for (const bot of deps.bots()) {
        if (cancelled(started)) return;
        if (!upkeepEnabled(bot) || deps.busy(bot.id)) continue;
        if (due(bot.id)) {
          try {
            await tidy(bot.id);
          } catch (error) {
            log(`memory upkeep: tidy failed for ${bot.id}: ${(error as Error).message}`);
          }
        }
        if (cancelled(started)) return;
        try {
          if (deps.busy(bot.id) || !dreamDue(bot.id)) continue;
          await dream(bot.id);
        } catch (error) {
          log(`memory upkeep: dream failed for ${bot.id}: ${(error as Error).message}`);
        }
      }
      const today = memoryDate(now());
      if (prunedOn !== today) {
        prunedOn = today;
        try {
          pruneRetiredFacts(RETIRED_FACTS_KEEP_MS, now().getTime());
        } catch (error) {
          log(`memory upkeep: could not prune forgotten facts: ${(error as Error).message}`);
        }
      }
      // after each bot's own tidy-up, so it reads notes already free of exact duplicates and expired lines
      if (cancelled(started) || !generalDue()) return;
      try {
        await consolidateGeneral();
      } catch (error) {
        log(`memory upkeep: general memory consolidation failed: ${(error as Error).message}`);
      }
    });
  }

  return {
    forgetBot(botId) {
      const state = loaded();
      if (!state.bots[botId]) return;
      delete state.bots[botId];
      unsaved = true;
      flush();
    },
    tidy,
    dream,
    ideas(botId) {
      const last = loaded().bots[botId]?.lastDream;
      return last && now().getTime() - last.at < IDEAS_FOR_MS ? { ideas: last.ideas, conversations: last.conversations } : { ideas: [], conversations: 0 };
    },
    status(botId) {
      const { lastTidy, lastDream } = loaded().bots[botId] ?? {};
      return { ...(lastTidy ? { lastTidy } : {}), ...(lastDream ? { lastDream } : {}), modelSteps: Boolean(deps.engine(botId)?.generateText) };
    },
    consolidateGeneral,
    generalStatus: () => (loaded().general?.last ? { last: loaded().general!.last } : {}),
    tick,
    start() {
      if (timer) return;
      const started = ++generation;
      const scheduledTick = () => { if (started === generation) void tick(); };
      timer = setInterval(scheduledTick, TIDY_CHECK_MS);
      timer.unref?.();
      first = setTimeout(scheduledTick, 60_000);
      first.unref?.();
    },
    stop() {
      generation++;
      if (timer) clearInterval(timer);
      timer = null;
      if (first) clearTimeout(first);
      first = null;
      // Whatever the last tick recorded is on disk before the timer stops carrying it.
      flush();
    },
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
    },
    async idle() {
      while (inflight.size) await Promise.allSettled(inflight);
    },
  };
}
