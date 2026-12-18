import { join } from "node:path";
import { z } from "zod";

import { APPROVAL_MODES, approvalModeFor, type ApprovalMode } from "../../shared/approval-mode.ts";
import type { DefaultBotFields } from "../../shared/default-bot.ts";
import type { BotActivity } from "../../shared/wire.ts";
import { readSavedStateOrEmpty, writeFileAtomicIfChanged } from "../atomic.ts";
import { whyNotOnline, type DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError, linkRoute } from "../device-link/route.ts";
import type { BotRow } from "../home-index/rows.ts";
import { openQuestion } from "../host/ask-cards.ts";
import { workThreadFor } from "../host/work-thread.ts";
import { reachRefusal, type RosterMember } from "../peer-roster.ts";
import { workOriginSchema, type WorkOrigin } from "../peer-provenance.ts";
import { lastOutcome } from "../remote-threads/remote-threads.ts";
import type { BotRecord, Store } from "../store.ts";

const POLL_MS = 1_000;
const STATE_TIMEOUT_MS = 5_000;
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
export const teammateState = linkRoute("teammate-state",
  z.object({ nodeId: z.string().min(1) }),
  z.union([z.object({ state: z.literal("running") }), outcome.extend({ state: z.literal("done") })]));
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

export interface TeammatesDeps {
  dataDir: string;
  link: DeviceLink;
  rows(): BotRow[];
  store: Pick<Store, "ownBot" | "taskByThread" | "createTask" | "workThread" | "activePath" | "messagesFor" | "patchMessage" | "onChange" | "setTaskClosedBy">;
  start(botId: string, threadId: string, text: string, origin: WorkOrigin, asker: { botId: string; name: string }): Promise<Opened>;
  unsettled(botId: string, threadId: string): boolean;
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

  const deviceOf = (id: string) => link.devices().find((device) => device.id === id);

  function elsewhere(): Teammate[] {
    return deps.rows().filter((row) => !store.ownBot(row.id)).map((row) => ({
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

  async function run(to: Teammate, node: { id: string; threadId: string; answer?: string }, from: BotRecord, fromThreadId: string, brief: string, origin: WorkOrigin, signal: AbortSignal): Promise<{ ok: boolean; text: string }> {
    try {
      await link.call(to.owner, teammateRun, { nodeId: node.id, botId: to.id, threadId: node.threadId, from: askerOf(from, fromThreadId), text: brief, ...(node.answer !== undefined ? { answer: node.answer } : {}), origin, carried: NOTHING_CARRIED });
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
        if (state.state === "done") return { ok: state.ok, text: state.result };
      } catch (error) {
        if (error instanceof DeviceLinkError && error.status === 404) return { ok: false, text: `${to.device} no longer has this work: ${error.message}` };
      }
    }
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

  link.handle(teammateState, async ({ nodeId }, caller) => {
    const record = handedBy(nodeId, caller.id);
    if (!record.done) {
      if (deps.unsettled(record.botId, record.threadId)) return { state: "running" as const };
      const path = store.activePath(record.threadId);
      const after = record.since ? path.slice(path.findIndex((message) => message.id === record.since) + 1) : path;
      const asked = openQuestion(after);
      const ended = lastOutcome(after);
      record.asked = asked?.id;
      record.done = asked?.card ? { ok: true, result: `NEEDS INPUT: ${asked.card.subtitle || asked.card.title}` }
        : ended ? { ok: ended.ok, result: ended.result } : { ok: false, result: "The thread ended without a reply." };
      record.at = Date.now();
      save();
    }
    return { state: "done" as const, ...record.done };
  });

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

  return { elsewhere, row, offline, open, run, close, level: (threadId: string) => levels.get(threadId) };
}

export type Teammates = ReturnType<typeof createTeammates>;
