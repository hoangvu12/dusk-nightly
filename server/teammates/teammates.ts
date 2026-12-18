import { join } from "node:path";
import { z } from "zod";

import { APPROVAL_MODES, approvalModeFor, type ApprovalMode } from "../../shared/approval-mode.ts";
import type { DefaultBotFields } from "../../shared/default-bot.ts";
import type { BotActivity } from "../../shared/wire.ts";
import { readSavedStateOrEmpty, writeFileAtomicIfChanged } from "../atomic.ts";
import type { HandoffView } from "../coordinator.ts";
import { isoSecond, lastSeen } from "../../shared/device-link.ts";
import { whyNotOnline, type DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError, linkRoute } from "../device-link/route.ts";
import type { BotRow } from "../home-index/rows.ts";
import { openQuestion } from "../host/ask-cards.ts";
import { workThreadFor } from "../host/work-thread.ts";
import { reachRefusal, type RosterMember } from "../peer-roster.ts";
import { workOriginSchema, type WorkOrigin } from "../peer-provenance.ts";
import { lastOutcome } from "../remote-threads/remote-threads.ts";
import { queuedThreadPosition } from "../steer-queue.ts";
import type { BotRecord, Message, Store } from "../store.ts";

const POLL_MS = 1_000;
const STATE_TIMEOUT_MS = 5_000;
const THREADS_TIMEOUT_MS = 3_000;
const UNREACHABLE_AFTER = 3;
const KEEP_DONE_MS = 24 * 60 * 60_000;

const asker = z.object({ botId: z.string().min(1), name: z.string(), threadId: z.string().min(1), peers: z.array(z.string()).optional(), visibility: z.unknown().optional() });
/** Devices on earlier versions require it on teammate-run and refuse work past their own hand-off limits; it is sent as zero. */
const carried = z.object({ depth: z.number().int().min(0), requests: z.number().int().min(0) });
const NOTHING_CARRIED = { depth: 0, requests: 0 };
const outcome = z.object({ ok: z.boolean(), result: z.string() });

const REMOTE_THREAD = ["idle", "busy", "full"] as const;
export type RemoteThread = typeof REMOTE_THREAD[number];

export const teammateOpen = linkRoute("teammate-open",
  z.object({ botId: z.string().min(1), from: asker, thread: z.string().min(1), title: z.string().optional(), notice: z.boolean() }),
  z.object({ threadId: z.string(), title: z.string(), level: z.enum(APPROVAL_MODES), thread: z.enum(REMOTE_THREAD).optional() }));
export const teammateRun = linkRoute("teammate-run",
  z.object({ nodeId: z.string().min(1), botId: z.string().min(1), threadId: z.string().min(1), from: asker, text: z.string().min(1), answer: z.string().optional(), origin: workOriginSchema, carried: carried.optional() }),
  z.object({}));
const step = z.object({ step: z.string(), at: z.number() });
export const teammateState = linkRoute("teammate-state",
  z.object({ nodeId: z.string().min(1) }),
  z.union([
    z.object({ state: z.literal("running"), startedAt: z.number().optional(), lastStep: step.optional() }),
    z.object({ state: z.literal("queued"), behind: z.string() }),
    outcome.extend({ state: z.literal("done"), endedAt: z.number().optional() }),
  ]));
const THREAD_STATES = ["running", "queued", "waiting-on-you", "idle", "closed"] as const;
const openedThread = z.object({ threadId: z.string(), botName: z.string(), title: z.string(), state: z.enum(THREAD_STATES), since: z.number().optional(), lastActivityAt: z.number().optional() });
export const teammateThreads = linkRoute("teammate-threads", z.object({ botId: z.string().min(1) }), z.object({ threads: z.array(openedThread) }));
export const teammateStop = linkRoute("teammate-stop", z.object({ nodeId: z.string().min(1) }), z.object({}));
export const teammateAnswered = linkRoute("teammate-answered", z.object({ nodeId: z.string().min(1), answer: z.string() }), z.object({}));
export const teammateClose = linkRoute("teammate-close", z.object({ nodeId: z.string().min(1), by: z.object({ botId: z.string().min(1), name: z.string() }) }), z.object({}));

const savedRun = z.object({
  nodeId: z.string(), caller: z.string(), botId: z.string(), threadId: z.string(), since: z.string().optional(),
  at: z.number(), done: outcome.optional(), asked: z.string().optional(), answeredHere: z.boolean().optional(),
});
type Run = z.infer<typeof savedRun>;

export interface Teammate extends RosterMember {
  owner: string;
  device: string;
  online: boolean;
  color: BotRecord["color"];
  model?: string;
}

type Opened = { state: "running" } | { state: "queued"; position: number } | { state: "failed"; error: string };
type ThreadState = typeof THREAD_STATES[number];

export type AwayThread = z.infer<typeof openedThread> & { device: string; knownAt?: number; offline?: string };
export type LiveWork = { status?: "queued"; waiting?: string; startedAt?: number; lastStep?: z.infer<typeof step>; unreachable?: string };

const NODE_STATES: Partial<Record<HandoffView["status"], ThreadState>> = { queued: "queued", running: "running", waiting: "running", resume: "running" };

export interface TeammatesDeps {
  dataDir: string;
  link: DeviceLink;
  rows(): BotRow[];
  store: Pick<Store, "bots" | "ownBot" | "tasks" | "taskByThread" | "createTask" | "workThread" | "activePath" | "messagesFor" | "patchMessage" | "onChange" | "setTaskClosedBy">;
  start(botId: string, threadId: string, text: string, origin: WorkOrigin, asker: { botId: string; name: string }): Promise<Opened>;
  unsettled(botId: string, threadId: string): boolean;
  busy(botId: string, threadId: string): boolean;
  threadState(botId: string, threadId: string): Exclude<ThreadState, "closed">;
  canStart(botId: string, threadId: string): boolean;
  stop(botId: string, threadId: string): Promise<void>;
  answered(nodeId: string, answer: string, deviceId: string): boolean;
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const askerOf = (from: BotRecord, threadId: string): z.input<typeof asker> => ({ botId: from.id, name: from.name, threadId, peers: from.peers, visibility: from.visibility });

export function createTeammates(deps: TeammatesDeps) {
  const { link, store } = deps;
  const file = join(deps.dataDir, "teammate-work.json");
  const runs = new Map(readSavedStateOrEmpty(file, z.array(savedRun), []).map((run) => [run.nodeId, run]));
  const save = () => {
    const kept = [...runs.values()].filter((run) => !run.done || Date.now() - run.at < KEEP_DONE_MS);
    writeFileAtomicIfChanged(file, `${JSON.stringify(kept, null, 2)}\n`);
  };
  const levels = new Map<string, ApprovalMode>();
  const heard = new Map<string, { at?: number; failures: number }>();

  const deviceOf = (id: string) => link.devices().find((device) => device.id === id);

  function elsewhere(): Teammate[] {
    return deps.rows().map((row) => ({
      id: row.id, owner: row.owner, name: text(row.name) ?? row.id, title: text(row.title), hidden: row.hidden === true, section: text(row.section),
      visibility: row.visibility, defaultBot: row.defaultBot as DefaultBotFields["defaultBot"], busy: row.busy === true, activity: text(row.activity) as BotActivity | undefined,
      color: (text(row.color) ?? "blue") as BotRecord["color"], model: text((row.modelSelection as { model?: unknown } | undefined)?.model),
      device: deviceOf(row.owner)?.name ?? row.owner, online: deviceOf(row.owner)?.online === true,
    }));
  }
  const row = (id: string) => elsewhere().find((one) => one.id === id);

  const offline = (to: Teammate) =>
    `${whyNotOnline(deviceOf(to.owner) ?? { name: to.device })} ${to.name} lives there, so nothing was sent. Tell the person; it can be sent once ${to.device} can be reached.`;

  function failure(to: Teammate, error: unknown): Error {
    if (error instanceof DeviceLinkError && error.status < 500) return new Error(error.message);
    return new Error(deviceOf(to.owner)?.online ? `${to.device} did not answer, so nothing was sent to ${to.name}.` : offline(to));
  }

  async function open(to: Teammate, from: BotRecord, fromThreadId: string, thread: string, title: string | undefined, notice: boolean): Promise<{ threadId: string; title: string; thread?: RemoteThread }> {
    try {
      const opened = await link.call(to.owner, teammateOpen, { botId: to.id, from: askerOf(from, fromThreadId), thread, title, notice });
      levels.set(opened.threadId, opened.level);
      return opened;
    } catch (error) {
      throw failure(to, error);
    }
  }

  const answered = (nodeId: string) => heard.set(nodeId, { at: Date.now(), failures: 0 });
  const unanswered = (to: Teammate, nodeId: string) => {
    const at = heard.get(nodeId)?.at, device = deviceOf(to.owner);
    const why = device?.online ? `${to.device} didn't answer in ${STATE_TIMEOUT_MS / 1_000} s.` : whyNotOnline(device ?? { name: to.device });
    return `${at ? `${lastSeen(isoSecond(at), Date.now(), "last heard")}; ` : ""}${why}`;
  };

  async function run(to: Teammate, node: { id: string; threadId: string; answer?: string }, from: BotRecord, fromThreadId: string, brief: string, origin: WorkOrigin, signal: AbortSignal): Promise<{ ok: boolean; text: string }> {
    try {
      await link.call(to.owner, teammateRun, { nodeId: node.id, botId: to.id, threadId: node.threadId, from: askerOf(from, fromThreadId), text: brief, ...(node.answer !== undefined ? { answer: node.answer } : {}), origin, carried: NOTHING_CARRIED });
      answered(node.id);
    } catch (error) {
      return { ok: false, text: failure(to, error).message };
    }
    for (;;) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, POLL_MS);
        signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      if (signal.aborted) {
        void link.call(to.owner, teammateStop, { nodeId: node.id }).catch(() => {});
        return { ok: false, text: "Coordinated work was stopped" };
      }
      try {
        const state = await link.call(to.owner, teammateState, { nodeId: node.id }, { timeoutMs: STATE_TIMEOUT_MS });
        answered(node.id);
        if (state.state === "done") return { ok: state.ok, text: state.result };
      } catch (error) {
        if (error instanceof DeviceLinkError && error.status === 404) return { ok: false, text: `${to.device} no longer has this work: ${error.message}` };
        const last = heard.get(node.id);
        heard.set(node.id, { ...last, failures: (last?.failures ?? 0) + 1 });
      }
    }
  }

  function unreachable(to: Teammate, nodeId: string): string | undefined {
    return (heard.get(nodeId)?.failures ?? 0) >= UNREACHABLE_AFTER ? unanswered(to, nodeId) : undefined;
  }

  async function live(to: Teammate, nodeId: string): Promise<LiveWork> {
    try {
      const state = await link.call(to.owner, teammateState, { nodeId }, { timeoutMs: STATE_TIMEOUT_MS });
      answered(nodeId);
      if (state.state === "queued") return { status: "queued", waiting: state.behind, startedAt: undefined };
      return state.state === "running" ? { ...(state.startedAt ? { startedAt: state.startedAt } : {}), ...(state.lastStep ? { lastStep: state.lastStep } : {}) } : {};
    } catch (error) {
      return error instanceof DeviceLinkError && error.status < 500 ? {} : { unreachable: unanswered(to, nodeId) };
    }
  }

  async function threads(asker: BotRecord, handed: ReadonlyArray<{ node: HandoffView; away: Teammate }>): Promise<{ threads: AwayThread[]; incomplete?: string }> {
    const owners = new Set([...elsewhere().map((one) => one.owner), ...handed.map(({ away }) => away.owner)]);
    const missed: string[] = [];
    const rows = await Promise.all([...owners].map(async (owner): Promise<AwayThread[]> => {
      const device = deviceOf(owner), name = device?.name ?? owner;
      let offline = device?.online ? undefined : whyNotOnline(device ?? { name });
      if (!offline) {
        try {
          return (await link.call(owner, teammateThreads, { botId: asker.id }, { timeoutMs: THREADS_TIMEOUT_MS })).threads.map((one) => ({ ...one, device: name }));
        } catch {
          offline = `${name} didn't answer in ${THREADS_TIMEOUT_MS / 1_000} s.`;
        }
      }
      missed.push(name);
      const latest = new Map<string, { node: HandoffView; away: Teammate }>();
      for (const one of handed) if (one.away.owner === owner && (latest.get(one.node.threadId)?.node.createdAt ?? -1) < one.node.createdAt) latest.set(one.node.threadId, one);
      return [...latest.values()].map(({ node, away }) => ({
        threadId: node.threadId, botName: away.name, device: name, offline, state: NODE_STATES[node.status] ?? "idle",
        title: deps.rows().find((row) => row.id === away.id)?.tasks?.find((task) => task.threadId === node.threadId)?.title ?? "untitled",
        knownAt: Math.max(heard.get(node.id)?.at ?? 0, node.lastProgressAt ?? node.createdAt),
      }));
    }));
    return { threads: rows.flat(), ...(missed.length ? { incomplete: `${missed.join(", ")} did not answer, so its threads show as last known and any it holds that this device never heard of are missing.` } : {}) };
  }

  const ownTarget = (botId: string, from: z.output<typeof asker>) => {
    const target = store.ownBot(botId);
    if (!target || target.hidden) throw new DeviceLinkError(404, `That bot is no longer on ${link.name}.`);
    const refused = reachRefusal({ id: from.botId, name: from.name, peers: from.peers, visibility: from.visibility }, target);
    if (refused) throw new DeviceLinkError(403, refused);
    return target;
  };

  link.handle(teammateOpen, async (input) => {
    const target = ownTarget(input.botId, input.from);
    let task;
    try {
      task = workThreadFor(store, { botId: target.id, botName: target.name, fromBotId: input.from.botId, fromThreadId: input.from.threadId, thread: input.thread,
        notice: input.notice, answering: undefined, also: () => true, reach: () => true });
    } catch (error) {
      throw new DeviceLinkError(400, error instanceof Error ? error.message : String(error));
    }
    const opened = { botId: input.from.botId, name: input.from.name, threadId: input.from.threadId, at: Date.now() };
    task ??= input.thread === "new"
      ? store.createTask(target.id, input.title || `From ${input.from.name}`, false, undefined, opened)
      : store.createTask(target.id, `@${input.from.name} · work`, false, undefined, { ...opened, kind: "work" });
    if (!task) throw new DeviceLinkError(404, `That bot is no longer on ${link.name}.`);
    const thread: RemoteThread = deps.unsettled(target.id, task.threadId) ? "busy" : deps.canStart(target.id, task.threadId) ? "idle" : "full";
    return { threadId: task.threadId, title: task.title, level: approvalModeFor(task), thread };
  });

  link.handle(teammateRun, async (input, caller) => {
    const target = ownTarget(input.botId, input.from);
    if (store.taskByThread(target.id, input.threadId)?.openedBy?.botId !== input.from.botId) throw new DeviceLinkError(403, `That thread is not one ${input.from.name} opened on ${target.name}.`);
    const known = runs.get(input.nodeId);
    if (known && !known.done) return {};
    if (known?.asked && known.answeredHere) {
      Object.assign(known, { done: undefined, since: known.asked, asked: undefined, answeredHere: undefined, at: Date.now() });
      save();
      return {};
    }
    const record: Run = { nodeId: input.nodeId, caller: caller.id, botId: target.id, threadId: input.threadId, since: store.activePath(input.threadId).at(-1)?.id, at: Date.now() };
    runs.set(record.nodeId, record);
    const asked = input.answer === undefined ? undefined : openQuestion(store.messagesFor(input.threadId));
    if (asked?.card) store.patchMessage(input.threadId, asked.id, { card: { ...asked.card, answered: "answer", answeredText: input.answer, answeredBy: { kind: "bot", name: input.from.name } } });
    const started = await deps.start(target.id, input.threadId, input.text, input.origin, { botId: input.from.botId, name: input.from.name });
    if (started.state === "failed") record.done = { ok: false, result: started.error };
    save();
    return {};
  });

  const handedBy = (nodeId: string, caller: string) => {
    const record = runs.get(nodeId);
    if (!record || record.caller !== caller) throw new DeviceLinkError(404, "No work with that id was handed here.");
    return record;
  };

  const behind = (record: Run) => {
    if (deps.busy(record.botId, record.threadId)) return "waits for the work still going in its thread there";
    const position = queuedThreadPosition(record.botId, record.threadId);
    return position === null ? "about to start there" : `waits for a free thread slot there, number ${position} in line`;
  };
  const stepOf = (messages: readonly Message[]) => {
    const row = messages.findLast((message) => message.kind === "activity" && message.tool);
    return row ? { lastStep: { step: row.tool!.name, at: row.at } } : {};
  };

  link.handle(teammateState, async ({ nodeId }, caller) => {
    const record = handedBy(nodeId, caller.id);
    if (!record.done) {
      const path = store.activePath(record.threadId);
      const after = record.since ? path.slice(path.findIndex((message) => message.id === record.since) + 1) : path;
      if (deps.unsettled(record.botId, record.threadId)) {
        const started = after.findIndex((message) => message.role === "user");
        return started < 0 ? { state: "queued" as const, behind: behind(record) } : { state: "running" as const, startedAt: after[started]!.at, ...stepOf(after.slice(started)) };
      }
      const asked = openQuestion(after);
      const ended = lastOutcome(after);
      record.asked = asked?.id;
      record.done = asked?.card ? { ok: true, result: `NEEDS INPUT: ${asked.card.subtitle || asked.card.title}` }
        : ended ? { ok: ended.ok, result: ended.result } : { ok: false, result: "The thread ended without a reply." };
      record.at = Date.now();
      save();
    }
    return { state: "done" as const, ...record.done, endedAt: record.at };
  });

  link.handle(teammateThreads, async ({ botId }) => ({
    threads: store.bots.filter((bot) => store.ownBot(bot.id) && !bot.hidden).flatMap((bot) => store.tasks(bot.id).flatMap((task) => {
      if (task.openedBy?.botId !== botId) return [];
      const now = deps.threadState(bot.id, task.threadId), state = now === "idle" && task.closedBy ? "closed" as const : now;
      return [{ threadId: task.threadId, botName: bot.name, title: task.title, state, ...(state === "running" && task.turnStartedAt ? { since: task.turnStartedAt } : {}), lastActivityAt: task.updatedAt ?? task.createdAt }];
    })).slice(0, 100),
  }));

  link.handle(teammateStop, async ({ nodeId }, caller) => {
    const record = handedBy(nodeId, caller.id);
    if (!record.done && deps.unsettled(record.botId, record.threadId)) await deps.stop(record.botId, record.threadId);
    return {};
  });

  link.handle(teammateClose, async ({ nodeId, by }, caller) => {
    const record = handedBy(nodeId, caller.id);
    const task = store.taskByThread(record.botId, record.threadId);
    if (task && !task.closedBy && task.openedBy?.kind === "work" && task.openedBy.botId === by.botId && !deps.unsettled(record.botId, record.threadId)) {
      store.setTaskClosedBy(record.botId, record.threadId, { ...by, at: Date.now() });
    }
    return {};
  });

  link.handle(teammateAnswered, async ({ nodeId, answer }, caller) => {
    if (!deps.answered(nodeId, answer, caller.id)) throw new DeviceLinkError(404, "No work handed from here waits on that question.");
    return {};
  });

  store.onChange(() => {
    for (const record of runs.values()) {
      if (!record.asked || record.answeredHere) continue;
      const card = store.messagesFor(record.threadId).find((message) => message.id === record.asked)?.card;
      if (card?.answered !== "answer" || card.answeredBy?.kind === "bot" || card.answeredText === undefined) continue;
      record.answeredHere = true;
      save();
      link.call(record.caller, teammateAnswered, { nodeId: record.nodeId, answer: card.answeredText }).catch(() => {
        record.answeredHere = undefined;
      });
    }
  });

  const close = (to: Teammate, nodeId: string, by: BotRecord) => link.call(to.owner, teammateClose, { nodeId, by: { botId: by.id, name: by.name } });

  return { elsewhere, row, offline, open, run, live, unreachable, threads, close, level: (threadId: string) => levels.get(threadId) };
}

export type Teammates = ReturnType<typeof createTeammates>;
