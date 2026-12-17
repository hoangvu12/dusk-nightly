import { z } from "zod";

import type { DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError, linkRoute } from "../device-link/route.ts";
import { workOriginSchema, type WorkOrigin } from "../peer-provenance.ts";
import { personOnly } from "../runtime/questions.ts";
import type { BotRecord, Message, Store } from "../store.ts";

const PAGE_CHARS = 16_000;

type Parent = { botId: string; threadId: string };
type Asker = { botId: string; deviceId?: string };
type Ancestor = Parent & { deviceId?: string };

export interface WorkerFamilies {
  started: ReadonlyArray<{ threadId: string; deviceId: string; parent: Parent }>;
  hosted: ReadonlyArray<{ threadId: string; parentDeviceId: string; parent: Parent }>;
}

export const workerThread = linkRoute("worker-thread",
  z.object({
    botId: z.string().min(1),
    threadId: z.string().min(1),
    from: z.object({ botId: z.string().min(1), name: z.string(), threadId: z.string().min(1), label: z.string(), device: z.string() }),
    action: z.enum(["message", "read", "stop"]),
    text: z.string().trim().min(1).max(100_000).optional(),
    since: z.string().min(1).optional(),
    offset: z.number().int().min(0).optional(),
    origin: workOriginSchema.optional(),
  }),
  z.object({ text: z.string(), label: z.string(), device: z.string() }));

type Request = z.output<typeof workerThread.input>;
type Done = z.output<typeof workerThread.output>;

export interface WorkerThreadsDeps {
  link: DeviceLink;
  store: Pick<Store, "botByThread" | "taskByThread" | "activePath" | "appendMessage">;
  families: WorkerFamilies;
  state(botId: string, threadId: string): "running" | "queued" | "waiting-on-you" | "idle";
  /** The question card a turn in `threadId` waits on, when words answer it. */
  openQuestion(threadId: string): { requestId: string; question: string } | undefined;
  answer(botId: string, threadId: string, requestId: string, text: string, by: { name: string }): Promise<boolean>;
  /** Hands `prompt` to the turn running in `threadId` at its next step; false when its engine cannot take it now. */
  steer(threadId: string, prompt: string): Promise<boolean>;
  /** Queues `text` for the thread's next turn, which starts now when nothing runs there. */
  queue(botId: string, threadId: string, text: string, options: { peerAsk: { botId: string; name: string }; origin?: WorkOrigin; prompt: string }): void;
  stop(botId: string, threadId: string): Promise<void>;
  /** A thread the asker started was stopped through stop_thread. */
  stopped(threadId: string): void;
}

const notYours = (threadId: string) =>
  `Thread ${threadId} is not one of yours: message_thread, read_thread and stop_thread reach only the threads you started with start_thread and the threads those started.`;

const STATE_WORDS = { running: "running", queued: "queued", "waiting-on-you": "waiting on the person", idle: "not running" } as const;

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

function rowLine(row: Message): string | null {
  const said = row.text?.trim() ?? "";
  if (row.kind === "text" && row.role === "user") return `[${row.id}] ${row.peerAsk ? `@${row.peerAsk.name}` : "person"}: ${said}`;
  if (row.kind === "text") return `[${row.id}] reply: ${said}`;
  if (row.kind === "activity" && row.tool) {
    const output = row.tool.output?.trim();
    return `[${row.id}] step: ${row.tool.name}${row.tool.ok === false ? " (failed)" : ""}${output ? `\n${output}` : ""}`;
  }
  if (row.card) {
    const asked = [row.card.title, row.card.subtitle].filter(Boolean).join(": ");
    const outcome = row.card.answeredText !== undefined ? `answered: ${row.card.answeredText}` : row.card.answered ? String(row.card.answered) : "waiting";
    return `[${row.id}] card: ${asked} (${outcome})`;
  }
  return null;
}

export function createWorkerThreads(deps: WorkerThreadsDeps) {
  const { link, store, families } = deps;

  const owned = (threadId: string) => {
    const bot = store.botByThread(threadId);
    const task = bot ? store.taskByThread(bot.id, threadId) : undefined;
    return bot && task ? { bot, task } : undefined;
  };

  /** The conversation that started `threadId`, with the Device it is on when that is another one: a thread started from
   * another Device keeps its record there, one opened here its opener. The same links count a thread's depth. */
  function parentOf(threadId: string): Ancestor | undefined {
    const record = families.hosted.find((one) => one.threadId === threadId);
    if (record) return { deviceId: record.parentDeviceId, botId: record.parent.botId, threadId: record.parent.threadId };
    const thread = owned(threadId);
    const opener = thread?.task.openedBy;
    return opener?.threadId && !opener.roomLane && opener.botId === thread!.bot.id ? { botId: opener.botId, threadId: opener.threadId } : undefined;
  }

  /** The conversation here that started `ancestor`, a thread on another Device. */
  const startedHere = (ancestor: Ancestor): Ancestor | undefined => {
    const record = families.started.find((one) => one.threadId === ancestor.threadId && one.deviceId === ancestor.deviceId);
    return record && { botId: record.parent.botId, threadId: record.parent.threadId };
  };

  /** Whether `threadId`, a thread here, hangs under a conversation of the asker's bot: on this Device for a bot here, or on
   * the asking Device for a bot there, followed up through the Devices its threads hop across. */
  function inTree(threadId: string, asker: Asker): boolean {
    const seen = new Set<string>();
    for (let up = parentOf(threadId); up && !seen.has(`${up.deviceId ?? ""}:${up.threadId}`); ) {
      seen.add(`${up.deviceId ?? ""}:${up.threadId}`);
      if (up.botId === asker.botId && up.deviceId === asker.deviceId) return true;
      up = up.deviceId ? startedHere(up) : parentOf(up.threadId);
    }
    return false;
  }

  /** Started records here whose parent hangs in the asker's tree: the next hops toward a thread on another Device. */
  const startedUnder = (asker: Asker) => families.started.filter((record) => (asker.deviceId ? inTree(record.parent.threadId, asker) : record.parent.botId === asker.botId));

  async function onDevice(deviceId: string, input: Request): Promise<Done | null> {
    try {
      return await link.call(deviceId, workerThread, input);
    } catch (error) {
      if (error instanceof DeviceLinkError && error.status === 404) return null;
      throw error;
    }
  }

  async function elsewhere(input: Request, asker: Asker): Promise<Done | null> {
    const under = startedUnder(asker);
    const exact = under.find((record) => record.threadId === input.threadId);
    if (exact) return onDevice(exact.deviceId, { ...input, botId: exact.parent.botId });
    const online = new Set(link.devices().filter((device) => device.online && !device.self).map((device) => device.id));
    for (const record of under) {
      if (!online.has(record.deviceId)) continue;
      online.delete(record.deviceId);
      const found = await onDevice(record.deviceId, { ...input, botId: record.parent.botId });
      if (found) return found;
    }
    return null;
  }

  async function here(input: Request): Promise<Done> {
    const { bot, task } = owned(input.threadId)!;
    const label = `#${task.title}`;
    const where = `${label} on ${link.name}`;
    const done = (text: string): Done => ({ text, label, device: link.name });
    if (input.action === "read") return done(read(bot, input.threadId, where, input.since, input.offset));
    if (input.action === "stop") {
      if (deps.state(bot.id, input.threadId) === "idle") return done(`${where} is not running: there is nothing to stop.`);
      await deps.stop(bot.id, input.threadId);
      return done(`Stopped the running turn of ${where}. The thread stays: message_thread starts it again.`);
    }
    return done(await message(bot, input, where));
  }

  function read(bot: BotRecord, threadId: string, where: string, since?: string, offset = 0): string {
    const rows = store.activePath(threadId);
    const start = since === undefined ? 0 : rows.findIndex((row) => row.id === since) + 1;
    if (start === 0 && since !== undefined) throw new DeviceLinkError(400, `${where} has no message ${since}: pass an id read_thread showed.`);
    const shown = rows.slice(start).flatMap((row) => rowLine(row) ?? []);
    const header = `${where} [thread id: ${threadId}], ${STATE_WORDS[deps.state(bot.id, threadId)]}.`;
    const last = rows.at(-1)?.id;
    const later = last ? `Pass since "${last}" to read only what comes after this.` : "";
    const whole = shown.join("\n");
    if (!whole) return [header, since === undefined ? "Nothing yet." : "Nothing new.", later].filter(Boolean).join("\n");
    const page = whole.slice(offset, offset + PAGE_CHARS);
    const end = offset + page.length;
    const more = end < whole.length
      ? `Characters ${offset}-${end} of ${whole.length}. Next page: read_thread with ${since === undefined ? "" : `since "${since}" and `}offset ${end}.`
      : later;
    return [header, page, more].join("\n");
  }

  async function message(bot: BotRecord, input: Request, where: string): Promise<string> {
    const { from } = input;
    const text = input.text!;
    const asked = deps.openQuestion(input.threadId);
    if (asked && !personOnly(asked.question)) {
      if (await deps.answer(bot.id, input.threadId, asked.requestId, text, from)) return `Answered the question ${where} waited on ("${clip(asked.question, 200)}"). It carries on with your answer.`;
    }
    const direct = parentOf(input.threadId)?.threadId === from.threadId;
    const line = `From ${direct ? "your parent thread" : "thread"} ${from.label} on ${from.device} [thread id: ${from.threadId}]:\n\n${text}`;
    const prompt = `${line}\n\n(This comes from a thread above yours in the same work, not the person's words. Your result reaches it when your turn ends.)`;
    const peerAsk = { botId: from.botId, name: from.name };
    const state = deps.state(bot.id, input.threadId);
    const waits = state === "waiting-on-you" ? " It waits on the person to answer a card there first." : "";
    if (state === "running" && await deps.steer(input.threadId, prompt)) {
      store.appendMessage(input.threadId, { role: "user", kind: "text", text: line, peerAsk, steered: true });
      return `Sent to ${where}. It is running, so it reads this at its next step.`;
    }
    deps.queue(bot.id, input.threadId, line, { peerAsk, ...(input.origin ? { origin: input.origin } : {}), prompt });
    if (state === "idle") return `Sent to ${where}. It was not running, so this starts a new turn there.`;
    return `Sent to ${where}. It reads this when its current turn ends.${waits}`;
  }

  async function route(input: Request, asker: Asker): Promise<Done> {
    if (owned(input.threadId)) {
      if (!inTree(input.threadId, asker)) throw new DeviceLinkError(403, notYours(input.threadId));
      return here(input);
    }
    const found = await elsewhere(input, asker);
    if (!found) throw new DeviceLinkError(404, notYours(input.threadId));
    return found;
  }

  link.handle(workerThread, (input, caller) => route(input, { botId: input.botId, deviceId: caller.id }));

  /** A tool call from `from`'s turn in `fromThreadId`. */
  async function act(from: BotRecord, fromThreadId: string, label: string, origin: WorkOrigin, body: Record<string, unknown>): Promise<{ status: number; body: Done | { error: string } }> {
    const threadId = typeof body.thread_id === "string" ? body.thread_id.trim() : "";
    const action = body.action;
    const text = typeof body.message === "string" ? body.message.trim() : "";
    if (!threadId || (action !== "message" && action !== "read" && action !== "stop") || (action === "message" && !text)) {
      return { status: 400, body: { error: "thread_id is required, and message too for message_thread" } };
    }
    if (threadId === fromThreadId) return { status: 400, body: { error: "That is the conversation you are in." } };
    const input: Request = {
      botId: from.id, threadId, action, ...(action === "message" ? { text, origin: origin.kind === "user" ? { kind: "user", request: origin.request } : origin } : {}),
      ...(typeof body.since === "string" && body.since.trim() ? { since: body.since.trim() } : {}),
      ...(Number.isSafeInteger(body.offset) && (body.offset as number) > 0 ? { offset: body.offset as number } : {}),
      from: { botId: from.id, name: from.name, threadId: fromThreadId, label, device: link.name },
    };
    try {
      const done = await route(input, { botId: from.id });
      if (action === "stop") deps.stopped(threadId);
      return { status: 200, body: done };
    } catch (error) {
      if (!(error instanceof DeviceLinkError)) throw error;
      return { status: error.status === 403 || error.status === 404 ? 403 : error.status === 400 ? 400 : 502, body: { error: error.message } };
    }
  }

  return { act };
}
