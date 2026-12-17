import { join } from "node:path";
import { z } from "zod";

import { APPROVAL_MODES, approvalModeFor, type ApprovalMode } from "../../shared/approval-mode.ts";
import type { DefaultBotFields } from "../../shared/default-bot.ts";
import type { BotActivity } from "../../shared/wire.ts";
import { readSavedStateOrEmpty, writeFileAtomicIfChanged } from "../atomic.ts";
import type { Carried } from "../coordinator.ts";
import type { DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError, linkRoute } from "../device-link/route.ts";
import type { ListedRow } from "../home-index/rows.ts";
import { workThreadFor } from "../host/work-thread.ts";
import { reachRefusal, type RosterMember } from "../peer-roster.ts";
import { workOriginSchema, type WorkOrigin } from "../peer-provenance.ts";
import { lastOutcome } from "../remote-threads/remote-threads.ts";
import type { BotRecord, Store } from "../store.ts";

const POLL_MS = 1_000;
const STATE_TIMEOUT_MS = 5_000;
const KEEP_DONE_MS = 24 * 60 * 60_000;

const asker = z.object({ botId: z.string().min(1), name: z.string(), threadId: z.string().min(1), peers: z.array(z.string()).optional(), visibility: z.unknown().optional() });
const carried = z.object({ depth: z.number().int().min(0), requests: z.number().int().min(0) });
const outcome = z.object({ ok: z.boolean(), result: z.string() });

export const teammateOpen = linkRoute("teammate-open",
  z.object({ botId: z.string().min(1), from: asker, thread: z.string().min(1), title: z.string().optional(), notice: z.boolean() }),
  z.object({ threadId: z.string(), title: z.string(), level: z.enum(APPROVAL_MODES) }));
export const teammateRun = linkRoute("teammate-run",
  z.object({ nodeId: z.string().min(1), botId: z.string().min(1), threadId: z.string().min(1), from: asker, text: z.string().min(1), origin: workOriginSchema, carried }),
  z.object({}));
export const teammateState = linkRoute("teammate-state",
  z.object({ nodeId: z.string().min(1) }),
  z.union([z.object({ state: z.literal("running") }), outcome.extend({ state: z.literal("done") })]));
export const teammateStop = linkRoute("teammate-stop", z.object({ nodeId: z.string().min(1) }), z.object({}));

const savedRun = z.object({
  nodeId: z.string(), caller: z.string(), botId: z.string(), threadId: z.string(), since: z.string().optional(),
  carried, at: z.number(), done: outcome.optional(),
});
type Run = z.infer<typeof savedRun>;

/** A bot that lives on another of the person's Devices, as its Index row lists it. */
export interface Teammate extends RosterMember {
  owner: string;
  device: string;
  online: boolean;
  color: string;
  model?: string;
}

type Opened = { state: "running" } | { state: "queued"; position: number } | { state: "failed"; error: string };

export interface TeammatesDeps {
  dataDir: string;
  link: DeviceLink;
  rows(): ListedRow[];
  store: Pick<Store, "ownBot" | "taskByThread" | "createTask" | "workThread" | "activePath">;
  start(botId: string, threadId: string, text: string, origin: WorkOrigin, asker: { botId: string; name: string }): Promise<Opened>;
  /** Whether the work in this thread is still going: running, queued, waiting on the person or on its own teammates. */
  live(botId: string, threadId: string): boolean;
  stop(botId: string, threadId: string): Promise<void>;
  progress(threadId: string): void;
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
      color: text(row.color) ?? "blue", model: text((row.modelSelection as { model?: unknown } | undefined)?.model),
      device: deviceOf(row.owner)?.name ?? row.owner, online: deviceOf(row.owner)?.online === true,
    }));
  }
  const row = (id: string) => elsewhere().find((one) => one.id === id);

  const offline = (to: Teammate) => `${to.name} lives on ${to.device}, which is offline, so nothing was sent. Tell the person; it can be sent once ${to.device} is back online.`;

  function failure(to: Teammate, error: unknown): Error {
    if (error instanceof DeviceLinkError && error.status < 500) return new Error(error.message);
    return new Error(deviceOf(to.owner)?.online ? `${to.device} did not answer, so nothing was sent to ${to.name}.` : offline(to));
  }

  async function open(to: Teammate, from: BotRecord, fromThreadId: string, thread: string, title: string | undefined, notice: boolean): Promise<{ threadId: string; title: string }> {
    try {
      const opened = await link.call(to.owner, teammateOpen, { botId: to.id, from: askerOf(from, fromThreadId), thread, title, notice });
      levels.set(opened.threadId, opened.level);
      return opened;
    } catch (error) {
      throw failure(to, error);
    }
  }

  async function run(to: Teammate, node: { id: string; threadId: string }, from: BotRecord, fromThreadId: string, brief: string, origin: WorkOrigin, carry: Carried, signal: AbortSignal): Promise<{ ok: boolean; text: string }> {
    try {
      await link.call(to.owner, teammateRun, { nodeId: node.id, botId: to.id, threadId: node.threadId, from: askerOf(from, fromThreadId), text: brief, origin, carried: carry });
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
        deps.progress(node.threadId);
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
    return { threadId: task.threadId, title: task.title, level: approvalModeFor(task) };
  });

  link.handle(teammateRun, async (input, caller) => {
    const target = ownTarget(input.botId, input.from);
    if (store.taskByThread(target.id, input.threadId)?.openedBy?.botId !== input.from.botId) throw new DeviceLinkError(403, `That thread is not one ${input.from.name} opened on ${target.name}.`);
    const known = runs.get(input.nodeId);
    if (known && !known.done) return {};
    const record: Run = { nodeId: input.nodeId, caller: caller.id, botId: target.id, threadId: input.threadId, since: store.activePath(input.threadId).at(-1)?.id, carried: input.carried, at: Date.now() };
    runs.set(record.nodeId, record);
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
      if (deps.live(record.botId, record.threadId)) return { state: "running" as const };
      const path = store.activePath(record.threadId);
      const ended = lastOutcome(record.since ? path.slice(path.findIndex((message) => message.id === record.since) + 1) : path);
      record.done = ended ? { ok: ended.ok, result: ended.result } : { ok: false, result: "The thread ended without a reply." };
      record.at = Date.now();
      save();
    }
    return { state: "done" as const, ...record.done };
  });

  link.handle(teammateStop, async ({ nodeId }, caller) => {
    const record = handedBy(nodeId, caller.id);
    if (!record.done && deps.live(record.botId, record.threadId)) await deps.stop(record.botId, record.threadId);
    return {};
  });

  /** What the work running in this thread had already used on the Device that handed it here. */
  const carriedInto = (threadId: string): Carried | undefined => [...runs.values()].findLast((record) => record.threadId === threadId && !record.done)?.carried;

  return { elsewhere, row, offline, open, run, level: (threadId: string) => levels.get(threadId), carriedInto };
}

export type Teammates = ReturnType<typeof createTeammates>;
