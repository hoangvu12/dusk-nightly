import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { DEVICE_THREAD_CARD } from "../../shared/ask-first.ts";
import type { AskFirstOutcome, AskFirstRequest } from "../ask-first.ts";
import { writeFileAtomicIfChanged } from "../atomic.ts";
import { botMoveRefusal } from "../bot-moves.ts";
import { onlineDevice, type DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError } from "../device-link/route.ts";
import { canReach } from "../peer-roster.ts";
import { workOrigin, workOriginSchema, type WorkOrigin } from "../peer-provenance.ts";
import { ownerOrAdmin } from "../request-auth.ts";
import { conversationLanguage, serverLine } from "../server-lines.ts";
import { hasQueuedSteeredMessages, queuedThreadPosition, queueSteeredMessage } from "../steer-queue.ts";
import type { BotRecord, Message, Store } from "../store.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import { remoteParent, remoteScope, remoteThreadState, remoteThreadStates, reportRemoteThread, startRemoteThread, type RemoteThreadState } from "./link-routes.ts";
import { createPersonas, hostedBot, type HostedBot, type PersonasDeps } from "./persona.ts";
import { createThreadMessages } from "./thread-messages.ts";

const REDELIVER_MS = 10_000;
const STATES_TIMEOUT_MS = 3_000;

const startedSchema = z.object({
  threadId: z.string(),
  deviceId: z.string(),
  title: z.string(),
  parent: remoteParent,
  origin: workOriginSchema,
  startedAt: z.number(),
  state: remoteThreadState,
});

const hostedSchema = z.object({
  threadId: z.string(),
  botId: z.string(),
  title: z.string(),
  parentDeviceId: z.string(),
  bot: hostedBot.optional(),
  plain: z.boolean().optional(),
  toolScope: remoteScope.optional(),
  parent: remoteParent,
  startedAt: z.number(),
  reported: z.object({ messageId: z.string(), ok: z.boolean(), result: z.string(), delivered: z.boolean() }).optional(),
});

const keptSchema = z.object({ threadId: z.string(), bot: hostedBot });

const savedSchema = z.object({ started: z.array(startedSchema).default([]), hosted: z.array(hostedSchema).default([]), kept: z.array(keptSchema).default([]) });

type HostedRemoteThread = z.infer<typeof hostedSchema>;

interface RemoteThreadRow {
  threadId: string;
  title: string;
  device: string;
  online: boolean;
  state: RemoteThreadState;
  startedAt: number;
}

type Opened = { state: "running" } | { state: "queued"; position: number } | { state: "failed"; error: string };

export interface RemoteThreadsDeps {
  dataDir: string;
  link: DeviceLink;
  store: Pick<Store, "bots" | "bot" | "createBot" | "patchBot" | "patchTask" | "botByThread" | "groupByThread" | "createTask" | "patchTask" | "taskByThread" | "activePath" | "appendMessage" | "onChange">;
  skills: PersonasDeps["skills"];
  mcp: PersonasDeps["mcp"];
  indexedTitle(threadId: string): string | undefined;
  openThread(botId: string, threadId: string, text: string, origin: WorkOrigin, asker: { botId: string; name: string }): Promise<Opened>;
  sourceApprovalMode(botId: string, threadId: string): z.infer<typeof startRemoteThread.input>["approvalMode"];
  checkModel(raw: unknown): { ok: true; selection: { instanceId: string; model: string } } | { ok: false; error: string };
  threadBusy(botId: string, threadId: string): boolean;
  awaitingAnswer(threadId: string): boolean;
  drainQueue(): void;
  roomReply(groupId: string, threadId: string, botId: string, text: string): boolean;
}

function load(file: string): z.infer<typeof savedSchema> {
  try {
    return savedSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return savedSchema.parse({});
  }
}

function lastOutcome(path: readonly Message[]): { messageId: string; ok: boolean; result: string } | null {
  const sent = path.findLastIndex((message) => message.role === "user");
  const after = sent < 0 ? [] : path.slice(sent + 1);
  const last = after.at(-1);
  if (!last) return null;
  const replies = after.filter((message) => message.role === "bot" && message.kind === "text" && message.text?.trim()).map((message) => message.text!.trim());
  if (replies.length) return { messageId: last.id, ok: true, result: replies.join("\n\n") };
  const failure = after.findLast((message) => message.kind === "activity" && message.tool?.ok === false)?.tool?.name;
  return { messageId: last.id, ok: false, result: failure ?? "The thread ended without a reply." };
}

export function createRemoteThreads(deps: RemoteThreadsDeps) {
  const { link, store } = deps;
  const file = join(deps.dataDir, "remote-threads.json");
  const saved = load(file);
  const save = () => writeFileAtomicIfChanged(file, `${JSON.stringify(saved, null, 2)}\n`);
  const deviceName = (id: string) => link.devices().find((device) => device.id === id)?.name ?? id;
  const hosted = new Map(saved.hosted.map((record) => [record.threadId, record]));
  const personas = createPersonas(deps, (threadId) => hosted.get(threadId));
  rmSync(join(deps.dataDir, "remote-personas.json"), { force: true });
  const slotOwner = (threadId?: string) => threadId ? hosted.get(threadId)?.parent.botId : undefined;
  const toolScope = (threadId: string) => hosted.get(threadId)?.toolScope;

  function liveState({ botId, threadId }: HostedRemoteThread): "running" | "queued" | "waiting-on-you" | null {
    const task = store.taskByThread(botId, threadId);
    if (!task) return null;
    if (task.activity === "waiting-on-you" || deps.awaitingAnswer(threadId)) return "waiting-on-you";
    if (deps.threadBusy(botId, threadId)) return "running";
    if (queuedThreadPosition(botId, threadId) !== null || hasQueuedSteeredMessages(botId, threadId)) return "queued";
    return null;
  }

  function hostedState(record: HostedRemoteThread): RemoteThreadState {
    const live = liveState(record);
    if (live) return live;
    if (!record.reported) return store.taskByThread(record.botId, record.threadId) ? "running" : "failed";
    return record.reported.ok ? "done" : "failed";
  }

  async function deliver(record: HostedRemoteThread): Promise<void> {
    const reported = record.reported;
    if (!reported || reported.delivered) return;
    try {
      await link.call(record.parentDeviceId, reportRemoteThread, { threadId: record.threadId, parentThreadId: record.parent.threadId, ok: reported.ok, result: reported.result });
    } catch (error) {
      if (!(error instanceof DeviceLinkError) || error.status >= 500) return;
      if (error.status === 409 && record.reported === reported && !reported.delivered) {
        const line = store.appendMessage(record.threadId, { role: "bot", kind: "activity", tool: { name: serverLine(conversationLanguage(record.threadId), "server.teammates.sendFailed", { detail: error.message }), ok: false } });
        reported.messageId = line.id;
      }
    }
    if (record.reported !== reported) return;
    reported.delivered = true;
    save();
  }

  const unsettled = new Set(saved.hosted.map((record) => record.threadId));
  function settle(): void {
    let changed = false;
    for (const record of saved.hosted) {
      if (liveState(record)) unsettled.add(record.threadId);
      if (!unsettled.has(record.threadId) || liveState(record)) continue;
      const outcome = store.taskByThread(record.botId, record.threadId) ? lastOutcome(store.activePath(record.threadId)) : { messageId: "deleted", ok: false, result: "The thread was deleted." };
      if (!outcome) continue;
      unsettled.delete(record.threadId);
      if (outcome.messageId === record.reported?.messageId) continue;
      record.reported = { ...outcome, delivered: false };
      changed = true;
      void deliver(record);
    }
    if (changed) save();
  }

  let settling = false;
  store.onChange(() => {
    if (settling || !saved.hosted.length) return;
    settling = true;
    setImmediate(() => {
      settling = false;
      settle();
    });
  });
  const redeliver = setInterval(() => {
    for (const record of saved.hosted) void deliver(record);
  }, REDELIVER_MS);
  redeliver.unref();

  function threadHolder(): BotRecord {
    const held = store.bots.find((bot) => bot.hostsThreads);
    if (held) return held;
    const made = store.createBot({ name: "Threads from other devices" }, { seedMessages: false });
    return store.patchBot(made.id, { hidden: true, hostsThreads: true })!;
  }

  link.handle(startRemoteThread, async (input, caller) => {
    const picked = deps.checkModel(input.modelSelection);
    if (!picked.ok) throw new DeviceLinkError(400, picked.error);
    const holder = threadHolder();
    const task = store.createTask(holder.id, input.title, false, undefined, undefined, undefined, picked.selection);
    if (!task) throw new DeviceLinkError(500, "Could not create the thread.");
    store.patchTask(holder.id, task.threadId, { approvalMode: input.approvalMode, autoApprove: input.approvalMode === "auto", alwaysAllow: [], parent: { botId: input.parent.botId, threadId: input.parent.threadId } });
    const record: HostedRemoteThread = { threadId: task.threadId, botId: holder.id, title: task.title, parentDeviceId: caller.id, bot: { ownerDeviceId: caller.id, botId: input.botId }, ...(input.plain ? { plain: true } : {}), toolScope: input.toolScope, parent: input.parent, startedAt: Date.now() };
    saved.hosted.push(record);
    hosted.set(task.threadId, record);
    unsettled.add(task.threadId);
    save();
    const opened = await deps.openThread(holder.id, task.threadId, input.message, input.origin, { botId: input.botId, name: input.botName });
    if (opened.state === "failed") {
      record.reported = { messageId: "not-started", ok: false, result: opened.error, delivered: true };
      unsettled.delete(task.threadId);
      save();
      return { threadId: task.threadId, botId: input.botId, title: task.title, state: "failed" as const, error: opened.error };
    }
    return { threadId: task.threadId, botId: input.botId, title: task.title, state: opened.state, ...(opened.state === "queued" ? { position: opened.position } : {}) };
  });

  link.handle(reportRemoteThread, async (input, caller) => {
    const record = saved.started.find((started) => started.threadId === input.threadId && started.deviceId === caller.id && started.parent.threadId === input.parentThreadId);
    if (!record) throw new DeviceLinkError(404, "No thread was started from here with that id.");
    const parent = store.bot(record.parent.botId);
    const moved = botMoveRefusal(parent);
    record.state = input.ok && !moved ? "done" : "failed";
    save();
    if (moved) throw new DeviceLinkError(409, moved);
    const room = store.groupByThread(record.parent.threadId);
    if (!parent || (!room?.memberIds.includes(parent.id) && !store.taskByThread(parent.id, record.parent.threadId) && parent.threadId !== record.parent.threadId)) return { delivered: true };
    const where = `#${record.title} on ${deviceName(record.deviceId)}`;
    const text = `${input.ok ? `${where} finished` : `${where} failed`} [thread id: ${record.threadId}]:\n\n${input.result}`;
    if (room) {
      deps.roomReply(room.id, record.parent.threadId, parent.id, text);
      return { delivered: true };
    }
    queueSteeredMessage(parent.id, record.parent.threadId, text, {
      peerAsk: { botId: parent.id, name: parent.name },
      origin: record.origin,
      prompt: `${text}\n\n(This is the reply of the thread you started on another device, not the person's words.)`,
    });
    deps.drainQueue();
    return { delivered: true };
  });

  link.handle(remoteThreadStates, async ({ threadIds }, caller) => {
    const states: Record<string, RemoteThreadState> = {};
    for (const record of saved.hosted) {
      if (record.parentDeviceId === caller.id && threadIds.includes(record.threadId)) states[record.threadId] = hostedState(record);
    }
    return { states };
  });

  async function start(from: BotRecord, fromThreadId: string, origin: WorkOrigin, body: Record<string, unknown>, ask?: (request: AskFirstRequest) => Promise<AskFirstOutcome>): Promise<{ status: number; body: Record<string, unknown> }> {
    const wanted = typeof body.device === "string" ? body.device : "";
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!wanted.trim() || !title || !message) return { status: 400, body: { error: "device, title and message are required" } };
    if (title.length > 80 || /[\r\n]/.test(title)) return { status: 400, body: { error: "title must be one line of at most 80 characters" } };
    const device = onlineDevice(link, wanted);
    if (device instanceof DeviceLinkError) return { status: device.status, body: { error: device.message } };
    if (device.self) return { status: 400, body: { error: `${device.name} is this device: leave device out to start a thread here.` } };
    const worker = body.teammate === undefined ? from : store.bots.find((bot) => bot.id === body.teammate && canReach(from, bot));
    if (!worker) return { status: 403, body: { error: "That teammate is not available to you." } };
    const asked = await ask?.({ tool: DEVICE_THREAD_CARD, subject: device.name, change: `${worker === from ? "" : `@${worker.name}: `}#${title}\n\n${message}` });
    if (asked === "deny") return { status: 403, body: { error: `The person did not allow starting #${title} on ${device.name}, so it did not start.` } };
    const parent = { botId: from.id, botName: from.name, threadId: fromThreadId };
    const sentOrigin: WorkOrigin = origin.kind === "user" ? { kind: "user", request: origin.request } : origin;
    let opened: z.output<typeof startRemoteThread.output>;
    try {
      const threadId = worker === from ? fromThreadId : worker.threadId;
      const approvalMode = deps.sourceApprovalMode(worker.id, threadId);
      opened = await link.call(device.id, startRemoteThread, { parent, title, message, origin: sentOrigin, approvalMode, toolScope: toolScope(threadId) ?? worker.toolScope, botId: worker.id, botName: worker.name, plain: body.plain === true, modelSelection: (body.modelSelection as { instanceId: string; model: string } | undefined) ?? { instanceId: worker.modelSelection.instanceId, model: worker.modelSelection.model } });
    } catch (error) {
      if (!(error instanceof DeviceLinkError)) throw error;
      const text = error.status === 504 ? error.message : `${device.name} refused it: ${error.message}`;
      return { status: error.status === 400 || error.status === 409 ? error.status : 502, body: { error: text } };
    }
    saved.started.push({ threadId: opened.threadId, deviceId: device.id, title: opened.title, parent, origin, startedAt: Date.now(), state: opened.state });
    save();
    store.appendMessage(fromThreadId, {
      role: "bot", kind: "activity",
      tool: { name: serverLine(conversationLanguage(fromThreadId), "server.remoteThreads.started", { title: opened.title, device: device.name }), ok: opened.state !== "failed" },
      threadRef: { botId: opened.botId, threadId: opened.threadId, title: opened.title, device: device.name },
      ...(store.groupByThread(fromThreadId) ? { from: { botId: from.id, name: from.name, color: from.color } } : {}),
    });
    return { status: 201, body: { ...opened, device: device.name } };
  }

  async function list(from: BotRecord): Promise<RemoteThreadRow[]> {
    const mine = saved.started.filter((record) => record.parent.botId === from.id);
    const online = new Set(link.devices().filter((device) => device.online).map((device) => device.id));
    await Promise.all([...new Set(mine.map((record) => record.deviceId))].filter((id) => online.has(id)).map(async (deviceId) => {
      const records = mine.filter((record) => record.deviceId === deviceId);
      try {
        const { states } = await link.call(deviceId, remoteThreadStates, { threadIds: records.map((record) => record.threadId) }, { timeoutMs: STATES_TIMEOUT_MS });
        for (const record of records) record.state = states[record.threadId] ?? record.state;
      } catch {
        online.delete(deviceId);
      }
    }));
    save();
    return mine.sort((a, b) => b.startedAt - a.startedAt).map((record) => ({
      threadId: record.threadId, title: deps.indexedTitle(record.threadId) ?? record.title, device: deviceName(record.deviceId), online: online.has(record.deviceId), state: record.state, startedAt: record.startedAt,
    }));
  }

  const messages = createThreadMessages({ ...deps, families: saved });
  const internalRoutes = (scope: {
    from: BotRecord; fromThreadId: string; origin: () => WorkOrigin;
    ownsThread: (botId: string, threadId: string) => boolean; startRefusal: () => string | null;
    ask: (request: AskFirstRequest) => Promise<AskFirstOutcome>;
  }): RouteHandler =>
    async ({ req, res, path, method, json, readBody }) => {
      const messaging = path === "/api/internal/thread-messages";
      if (path !== "/api/internal/remote-threads" && !messaging) return PASS;
      if (!scope.ownsThread(scope.from.id, scope.fromThreadId)) return json(res, 403, { error: "source conversation does not belong to sender" });
      if (messaging) {
        if (method !== "POST") return PASS;
        const sent = await messages.send(scope.from, scope.fromThreadId, scope.origin(), await readBody(req, 200_000));
        return json(res, sent.status, sent.body);
      }
      if (method === "GET") return json(res, 200, { threads: await list(scope.from) });
      if (method !== "POST") return PASS;
      const refused = scope.startRefusal();
      if (refused) return json(res, 403, { error: refused });
      const started = await start(scope.from, scope.fromThreadId, scope.origin(), await readBody(req, 200_000), scope.ask);
      return json(res, started.status, started.body);
    };

  const routes: RouteHandler = async ({ req, res, path, method, auth, json, readBody }) => {
    const asked = /^\/api\/bots\/([^/]+)\/(devices|device-threads)$/.exec(path);
    const bot = asked && ownerOrAdmin(auth) ? store.bot(decodeURIComponent(asked[1]!)) : undefined;
    if (!bot) return PASS;
    if (asked![2] === "devices") return method === "GET" ? json(res, 200, { devices: link.devices() }) : PASS;
    if (method !== "POST") return PASS;
    const body = await readBody(req, 200_000);
    const threadId = typeof body.threadId === "string" ? body.threadId : "";
    if (!store.taskByThread(bot.id, threadId) && bot.threadId !== threadId) return json(res, 404, { error: "That conversation is not this bot's." });
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const started = await start(bot, threadId, workOrigin({ role: "user", kind: "text", text: message }),
      { device: body.device, title: message.split("\n", 1)[0]!.trim().slice(0, 80), message });
    return json(res, started.status, started.body);
  };

  const hostedFor = (threadId: string) => hosted.get(threadId)?.bot ?? saved.kept.find((record) => record.threadId === threadId)?.bot;

  function keepUnder(bot: HostedBot, from: BotRecord, threadIds: string[]): void {
    const moving = (from.tasks ?? []).filter((task) => threadIds.includes(task.threadId));
    if (!moving.length) return;
    const holder = threadHolder();
    const archivedAt = Date.now();
    store.patchBot(holder.id, { tasks: [...holder.tasks ?? [], ...moving.map((task) => ({ ...task, archivedAt: task.archivedAt ?? archivedAt }))] });
    store.patchBot(from.id, { tasks: (from.tasks ?? []).filter((task) => !threadIds.includes(task.threadId)) });
    saved.kept.push(...moving.map((task) => ({ threadId: task.threadId, bot })));
    save();
  }

  const holderId = () => store.bots.find((bot) => bot.hostsThreads)?.id;
  const hosts = (botId: string) => [...hosted.values(), ...saved.kept].some((record) => record.bot?.botId === botId);
  return { internalRoutes, personas, routes, slotOwner, toolScope, hostedFor, holderId, hosts, keepUnder };
}
