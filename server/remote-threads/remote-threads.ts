import { rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { approvalModeFor, approvalModeWidens } from "../../shared/approval-mode.ts";
import { DEVICE_THREAD_CARD } from "../../shared/ask-first.ts";
import { PERSON_STOPPED_TURN_NAME } from "../../shared/client-cancel.ts";
import type { AskFirstOutcome, AskFirstRequest } from "../ask-first.ts";
import { readSavedStateOrEmpty, writeFileAtomicIfChanged } from "../atomic.ts";
import { soulHash } from "../bot-folder.ts";
import { rotationColor } from "../bot-look.ts";
import { botMoveRefusal } from "../bot-moves.ts";
import { livesOn } from "../device-move/moved-out.ts";
import { newId } from "../contracts.ts";
import { onlineDevice, whyNotOnline, type DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError } from "../device-link/route.ts";
import type { DefaultSelectionContext } from "../default-model-selection.ts";
import { signInWarning, threadEngine, type DeviceEngine } from "../device-engines.ts";
import { canReach } from "../peer-roster.ts";
import { workOrigin, workOriginSchema, type WorkOrigin } from "../peer-provenance.ts";
import { ownerOrAdmin } from "../request-auth.ts";
import { conversationLanguage, serverLine } from "../server-lines.ts";
import { hasQueuedSteeredMessages, queuedThreadPosition } from "../steer-queue.ts";
import { savedTask, threadTitleFrom, type BotRecord, type Message, type Store, type TaskRecord } from "../store.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import { remoteParent, remoteScope, remoteThreadState, remoteThreadStates, reportRemoteThread, startRemoteThread, type RemoteThreadState } from "./link-routes.ts";
import { createPersonas, hostedBot, type HostedBot, type PersonasDeps } from "./persona.ts";
import { createThreadMessages } from "./thread-messages.ts";
import { createWorkerThreads, notYoursToMessage, type WorkerThreadsDeps } from "./worker-threads.ts";
import { type ResultWakes, THREAD_RESULT_NOTE } from "../host/result-wakes.ts";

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
  heardAt: z.number().optional(),
});

const taskSchema = z.custom<TaskRecord>((value) => typeof value === "object" && value !== null && typeof (value as TaskRecord).threadId === "string");

const hostedSchema = z.object({
  threadId: z.string(),
  bot: hostedBot.optional(),
  botName: z.string().default(""),
  title: z.string(),
  parentDeviceId: z.string(),
  plain: z.boolean().optional(),
  toolScope: remoteScope.optional(),
  computerAllowed: z.boolean().default(true),
  parent: remoteParent,
  depth: z.number().int().min(1).default(1),
  startedAt: z.number(),
  reported: z.object({ messageId: z.string(), ok: z.boolean(), result: z.string(), delivered: z.boolean() }).optional(),
  task: taskSchema.optional(),
});

const keptSchema = z.object({ threadId: z.string(), bot: hostedBot, task: taskSchema.optional() });

const savedSchema = z.object({ started: z.array(startedSchema).default([]), hosted: z.array(hostedSchema).default([]), kept: z.array(keptSchema).default([]) });

type Saved = z.infer<typeof savedSchema>;
type HostedRemoteThread = Omit<Saved["hosted"][number], "bot" | "task"> & { bot: HostedBot };
type KeptThread = Omit<Saved["kept"][number], "task">;

interface RemoteThreadRow {
  threadId: string;
  title: string;
  device: string;
  state: RemoteThreadState;
  startedAt: number;
  lastActivityAt?: number;
  knownAt?: number;
  offline?: string;
}

type Opened = { state: "running" } | { state: "queued"; position: number } | { state: "failed"; error: string };

export interface RemoteThreadsDeps {
  dataDir: string;
  link: DeviceLink;
  store: Pick<Store, "bots" | "bot" | "ownBot" | "createTask" | "hostThreads" | "patchBot" | "deleteBot" | "botByThread" | "groupByThread" | "patchTask" | "taskByThread" | "activePath" | "appendMessage" | "onChange" | "tasks">;
  movedOut: PersonasDeps["movedOut"];
  skills: PersonasDeps["skills"];
  mcp: PersonasDeps["mcp"];
  indexedTitle(threadId: string): string | undefined;
  openThread(botId: string, threadId: string, text: string, origin: WorkOrigin, asker: { botId: string; name: string }): Promise<Opened>;
  sourceApprovalMode(botId: string, threadId: string): z.infer<typeof startRemoteThread.input>["approvalMode"];
  checkModel(raw: unknown): { ok: true; selection: { instanceId: string; model: string } } | { ok: false; error: string };
  threadDepth(threadId: string): number;
  engines(): Promise<DeviceEngine[]>;
  engineContext: DefaultSelectionContext;
  threadBusy(botId: string, threadId: string): boolean;
  workUnder(botId: string, threadId: string): boolean;
  awaitingAnswer(threadId: string): boolean;
  drainQueue(): void;
  roomReply(groupId: string, threadId: string, botId: string, text: string): boolean;
  workers: Pick<WorkerThreadsDeps, "state" | "answerableQuestion" | "answer" | "steer" | "queue" | "stop" | "openedOn" | "messaged" | "stopped" | "stopJobs">;
  results: Pick<ResultWakes, "deliver">;
}

const load = (file: string): Saved => readSavedStateOrEmpty(file, savedSchema, savedSchema.parse({}));

const REPORT_CAP = 16_000;

export const clippedReport = (result: string) => result.length <= REPORT_CAP ? result
  : `${result.slice(0, REPORT_CAP)}\n\n[Cut at ${REPORT_CAP.toLocaleString("en")} characters: read the whole report with read_thread.]`;

export function lastOutcome(path: readonly Message[], deliveredThrough?: string): { messageId: string; ok: boolean; result: string } | null {
  const sent = path.findLastIndex((message) => message.role === "user");
  const delivered = deliveredThrough === undefined ? -1 : path.findIndex((message) => message.id === deliveredThrough);
  const after = sent < 0 ? [] : path.slice(Math.max(sent, delivered) + 1);
  const last = after.at(-1);
  if (!last || after.some((message) => message.kind === "activity" && message.tool?.name === PERSON_STOPPED_TURN_NAME)) return null;
  const said = (message: Message) => message.role === "bot" && message.kind === "text" && !message.sideReply && !message.autoSummary && Boolean(message.text?.trim());
  const report = after.findLast((message) => said(message) && message.turnTerminal) ?? after.findLast(said);
  const reportAt = report ? after.lastIndexOf(report) : -1;
  const failure = after.findLast((message, index) => index > reportAt && message.kind === "activity" && message.tool?.ok === false)?.tool?.name;
  if (report && !failure && report.turnSucceeded !== false) return { messageId: last.id, ok: true, result: report.text!.trim() };
  if (report) return { messageId: last.id, ok: false, result: `${failure ?? "The turn failed"} after this reply:\n\n${report.text!.trim()}` };
  if (delivered > sent) return null;
  return { messageId: last.id, ok: false, result: failure ?? "The thread ended without a reply." };
}

const isHolder = (bot: BotRecord) => (bot as { hostsThreads?: unknown }).hostsThreads === true;

export function createRemoteThreads(deps: RemoteThreadsDeps) {
  const { link, store } = deps;
  const file = join(deps.dataDir, "remote-threads.json");
  const loaded = load(file);
  const holder = store.bots.find(isHolder);
  const asBots = new Map<string, BotRecord>();

  function hostedBotRecord(bot: HostedBot, name: string, task: TaskRecord): BotRecord {
    const known = asBots.get(bot.botId);
    if (known) {
      known.tasks = [task, ...(known.tasks ?? []).filter((one) => one.threadId !== task.threadId)];
      return known;
    }
    const made: BotRecord = {
      id: bot.botId, threadId: task.threadId, name, title: "", description: "", soul: "", soulHash: soulHash(""), notifications: true, color: rotationColor(0),
      unread: false, modelSelection: structuredClone(task.modelSelection!), approvalMode: "ask", resumeCursors: {}, createdAt: task.createdAt, cloudBackend: "vps", tasks: [task],
    };
    asBots.set(bot.botId, made);
    return made;
  }

  const legacyTask = (threadId: string, task: TaskRecord | undefined): TaskRecord | undefined => {
    const found = task ?? holder?.tasks?.find((one) => one.threadId === threadId);
    return found && { ...found, modelSelection: found.modelSelection ?? holder?.modelSelection };
  };
  const saved: { started: Saved["started"]; hosted: HostedRemoteThread[]; kept: KeptThread[] } = { started: loaded.started, hosted: [], kept: [] };
  for (const { task, ...row } of loaded.hosted) {
    const bot = row.bot ?? { ownerDeviceId: row.parentDeviceId, botId: row.parent.botId };
    const kept = legacyTask(row.threadId, task);
    const record: HostedRemoteThread = { ...row, bot, ...(row.bot ? {} : { plain: true }), botName: row.botName || row.parent.botName };
    saved.hosted.push(record);
    if (kept) hostedBotRecord(bot, record.botName, kept);
  }
  for (const { task, ...row } of loaded.kept) {
    saved.kept.push(row);
    const kept = legacyTask(row.threadId, task);
    if (kept) hostedBotRecord(row.bot, "", kept);
  }

  const taskOf = (botId: string, threadId: string) => asBots.get(botId)?.tasks?.find((task) => task.threadId === threadId);
  const save = () => {
    const withTask = <T extends { threadId: string; bot: HostedBot }>(row: T) => {
      const task = taskOf(row.bot.botId, row.threadId);
      return task ? { ...row, task: savedTask(task) } : row;
    };
    writeFileAtomicIfChanged(file, `${JSON.stringify({ started: saved.started, hosted: saved.hosted.map(withTask), kept: saved.kept.map(withTask) }, null, 2)}\n`);
  };
  const hosted = new Map(saved.hosted.filter((record) => !store.ownBot(record.bot.botId)).map((record) => [record.threadId, record]));
  const hostedFor = (threadId: string) => hosted.get(threadId)?.bot ?? saved.kept.find((record) => record.threadId === threadId)?.bot;

  store.hostThreads({
    bot: (id) => asBots.get(id),
    botByThread: (threadId) => {
      const bot = hostedFor(threadId);
      if (bot) return taskOf(bot.botId, threadId) ? asBots.get(bot.botId) : undefined;
      return [...asBots.values()].find((one) => one.tasks?.some((task) => task.threadId === threadId && task.openedBy !== undefined));
    },
    computerAllowed: (threadId) => hosted.get(threadId)?.computerAllowed,
    save,
  });
  save();
  if (holder) {
    store.patchBot(holder.id, { tasks: [], threadId: newId() });
    store.deleteBot(holder.id);
  }

  const deviceName = (id: string) => link.devices().find((device) => device.id === id)?.name ?? id;
  const personas = createPersonas(deps, (threadId) => hosted.get(threadId));
  rmSync(join(deps.dataDir, "remote-personas.json"), { force: true });
  const slotOwner = (threadId?: string) => threadId ? hosted.get(threadId)?.parent.botId : undefined;
  const toolScope = (threadId: string) => hosted.get(threadId)?.toolScope;

  function liveState({ bot: { botId }, threadId }: HostedRemoteThread): "running" | "queued" | "waiting-on-you" | null {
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
    if (!record.reported) return store.taskByThread(record.bot.botId, record.threadId) ? "running" : "failed";
    return record.reported.ok ? "done" : "failed";
  }

  const sending = new WeakSet<NonNullable<HostedRemoteThread["reported"]>>();
  async function deliver(record: HostedRemoteThread): Promise<void> {
    const reported = record.reported;
    if (!reported || reported.delivered || sending.has(reported)) return;
    sending.add(reported);
    try {
      await link.call(record.parentDeviceId, reportRemoteThread, { threadId: record.threadId, parentThreadId: record.parent.threadId, ok: reported.ok, result: reported.result });
    } catch (error) {
      if (!(error instanceof DeviceLinkError) || error.status >= 500) return;
      if (error.status === 409 && record.reported === reported && !reported.delivered) {
        const line = store.appendMessage(record.threadId, { role: "bot", kind: "activity", tool: { name: serverLine(conversationLanguage(record.threadId), "server.teammates.sendFailed", { detail: error.message }), ok: false } });
        reported.messageId = line.id;
      }
    } finally {
      sending.delete(reported);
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
      if (!unsettled.has(record.threadId) || liveState(record) || deps.workUnder(record.bot.botId, record.threadId)) continue;
      unsettled.delete(record.threadId);
      const outcome = store.taskByThread(record.bot.botId, record.threadId) ? lastOutcome(store.activePath(record.threadId), record.reported?.messageId) : { messageId: "deleted", ok: false, result: "The thread was deleted." };
      if (!outcome || outcome.messageId === record.reported?.messageId) continue;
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

  link.handle(startRemoteThread, async (input, caller) => {
    const engines = await deps.engines();
    const picked = deps.checkModel(threadEngine(engines, input.modelSelection, input.engineNamed, deps.engineContext));
    if (!picked.ok) throw new DeviceLinkError(400, picked.error);
    const warning = signInWarning(engines, picked.selection, link.name);
    const bot = { ownerDeviceId: input.ownerDeviceId ?? caller.id, botId: input.botId };
    const createdAt = Date.now();
    const own = store.ownBot(input.botId);
    const task: TaskRecord | null = own ? store.createTask(own.id, input.title, false, undefined, undefined, undefined, picked.selection, undefined, false, true) : {
      threadId: newId(), title: threadTitleFrom(input.title), createdAt, updatedAt: createdAt, resumeCursors: {}, modelSelection: picked.selection,
      approvalMode: input.approvalMode, autoApprove: input.approvalMode === "auto", alwaysAllow: [], unread: false, activity: "idle", busy: false,
    };
    if (!task) throw new DeviceLinkError(409, "That bot is no longer on its device.");
    const record: HostedRemoteThread = {
      threadId: task.threadId, bot, botName: input.botName, title: task.title, parentDeviceId: caller.id, ...(input.plain ? { plain: true } : {}), toolScope: input.toolScope,
      computerAllowed: input.computerAllowed, parent: input.parent, depth: input.depth, startedAt: createdAt,
    };
    saved.hosted.push(record);
    unsettled.add(task.threadId);
    if (!own) {
      hosted.set(task.threadId, record);
      hostedBotRecord(bot, input.botName, task);
    }
    store.patchTask(bot.botId, task.threadId, { parent: { botId: input.parent.botId, threadId: input.parent.threadId }, approvalMode: input.approvalMode, autoApprove: input.approvalMode === "auto" });
    const opened = await deps.openThread(bot.botId, task.threadId, input.message, input.origin, { botId: input.botId, name: input.botName });
    if (opened.state === "failed") {
      record.reported = { messageId: "not-started", ok: false, result: opened.error, delivered: true };
      unsettled.delete(task.threadId);
      save();
      return { threadId: task.threadId, botId: input.botId, title: task.title, state: "failed" as const, error: opened.error, warning };
    }
    return { threadId: task.threadId, botId: input.botId, title: task.title, state: opened.state, ...(opened.state === "queued" ? { position: opened.position } : {}), warning };
  });

  link.handle(reportRemoteThread, async (input, caller) => {
    const record = saved.started.find((started) => started.threadId === input.threadId && started.deviceId === caller.id && started.parent.threadId === input.parentThreadId);
    if (!record) throw new DeviceLinkError(404, "No thread was started from here with that id.");
    const parent = store.bot(record.parent.botId);
    const gone = parent ? null : deps.movedOut.get(record.parent.botId);
    const moved = gone ? livesOn(gone, deviceName(gone.to)) : botMoveRefusal(parent);
    record.state = input.ok && !moved ? "done" : "failed";
    record.heardAt = Date.now();
    save();
    if (moved) throw new DeviceLinkError(409, moved);
    const room = store.groupByThread(record.parent.threadId);
    if (!parent || (!room?.memberIds.includes(parent.id) && !store.taskByThread(parent.id, record.parent.threadId) && parent.threadId !== record.parent.threadId)) return { delivered: true };
    const where = `#${record.title} on ${deviceName(record.deviceId)}`;
    const text = `${input.ok ? `${where} finished` : `${where} failed`} [thread id: ${record.threadId}]:\n\n${clippedReport(input.result)}`;
    if (room) {
      deps.roomReply(room.id, record.parent.threadId, parent.id, text);
      return { delivered: true };
    }
    deps.results.deliver(parent.id, record.parent.threadId, {
      text, peerAsk: { botId: parent.id, name: parent.name }, origin: record.origin, accepted: () => {},
      prompt: `${text}\n\n${THREAD_RESULT_NOTE}`,
    });
    return { delivered: true };
  });

  link.handle(remoteThreadStates, async ({ threadIds }, caller) => {
    const states: Record<string, RemoteThreadState> = {}, lastActivityAt: Record<string, number> = {};
    for (const record of saved.hosted) {
      if (record.parentDeviceId !== caller.id || !threadIds.includes(record.threadId)) continue;
      states[record.threadId] = hostedState(record);
      const task = store.taskByThread(record.bot.botId, record.threadId);
      if (task) lastActivityAt[record.threadId] = task.updatedAt ?? task.createdAt;
    }
    return { states, lastActivityAt };
  });

  async function start(from: BotRecord, fromThreadId: string, origin: WorkOrigin, body: Record<string, unknown>, ask?: (request: AskFirstRequest) => Promise<AskFirstOutcome>): Promise<{ status: number; body: Record<string, unknown> }> {
    const wanted = typeof body.device === "string" ? body.device : "";
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!wanted.trim() || !title || !message) return { status: 400, body: { error: "device, title and message are required" } };
    if (title.length > 80 || /[\r\n]/.test(title)) return { status: 400, body: { error: "title must be one line of at most 80 characters" } };
    const device = onlineDevice(link, wanted);
    if (device instanceof DeviceLinkError) return { status: device.status, body: { error: device.message } };
    if (device.self) return { status: 200, body: { here: true, device: device.name } };
    const worker = body.teammate === undefined ? from : store.bots.find((bot) => bot.id === body.teammate && canReach(from, bot));
    if (!worker) return { status: 403, body: { error: "That teammate is not available to you." } };
    const asked = await ask?.({ tool: DEVICE_THREAD_CARD, subject: device.name, change: `${worker === from ? "" : `@${worker.name}: `}#${title}\n\n${message}` });
    if (asked === "deny") return { status: 403, body: { error: `The person did not allow starting #${title} on ${device.name}, so it did not start.` } };
    const parent = { botId: from.id, botName: from.name, threadId: fromThreadId };
    const sentOrigin: WorkOrigin = origin.kind === "user" ? { kind: "user", request: origin.request } : origin;
    let opened: z.output<typeof startRemoteThread.output>;
    try {
      const threadId = worker === from ? fromThreadId : worker.threadId;
      const threadMode = deps.sourceApprovalMode(worker.id, threadId), botMode = approvalModeFor(worker);
      const approvalMode = approvalModeWidens(botMode, threadMode) ? botMode : threadMode;
      opened = await link.call(device.id, startRemoteThread, { parent, title, message, origin: sentOrigin, approvalMode, toolScope: toolScope(threadId) ?? worker.toolScope, computerAllowed: worker.computer !== "off", depth: deps.threadDepth(fromThreadId) + 1, botId: worker.id, ownerDeviceId: hosted.get(threadId)?.bot.ownerDeviceId, botName: worker.name, plain: body.plain === true, engineNamed: body.modelSelection !== undefined, modelSelection: (body.modelSelection as { instanceId: string; model: string } | undefined) ?? { instanceId: worker.modelSelection.instanceId, model: worker.modelSelection.model } });
    } catch (error) {
      if (!(error instanceof DeviceLinkError)) throw error;
      const text = error.status === 504 ? error.message : `${device.name} refused it: ${error.message}`;
      return { status: error.status === 400 || error.status === 409 ? error.status : 502, body: { error: text } };
    }
    saved.started.push({ threadId: opened.threadId, deviceId: device.id, title: opened.title, parent, origin, startedAt: Date.now(), state: opened.state, heardAt: Date.now() });
    save();
    store.appendMessage(fromThreadId, {
      role: "bot", kind: "activity",
      tool: { name: serverLine(conversationLanguage(fromThreadId), "server.remoteThreads.started", { title: opened.title, device: device.name }), ok: opened.state !== "failed" },
      threadRef: { botId: opened.botId, threadId: opened.threadId, title: opened.title, device: device.name },
      ...(store.groupByThread(fromThreadId) ? { from: { botId: from.id, name: from.name, color: from.color } } : {}),
    });
    return { status: 201, body: { ...opened, device: device.name } };
  }

  const heard = new Map<string, { state: RemoteThreadState; at: number }>();
  async function list(from: BotRecord): Promise<RemoteThreadRow[]> {
    const mine = saved.started.filter((record) => record.parent.botId === from.id);
    const live = new Map<string, { state: RemoteThreadState; lastActivityAt?: number }>(), offline = new Map<string, string>();
    await Promise.all([...new Set(mine.map((record) => record.deviceId))].map(async (deviceId) => {
      const device = link.devices().find((one) => one.id === deviceId) ?? { name: deviceId, online: false };
      if (!device.online) return void offline.set(deviceId, whyNotOnline(device));
      const records = mine.filter((record) => record.deviceId === deviceId);
      try {
        const answer = await link.call(deviceId, remoteThreadStates, { threadIds: records.map((record) => record.threadId) }, { timeoutMs: STATES_TIMEOUT_MS });
        for (const [threadId, state] of Object.entries(answer.states)) {
          live.set(threadId, { state, lastActivityAt: answer.lastActivityAt?.[threadId] });
          heard.set(threadId, { state, at: Date.now() });
        }
      } catch {
        offline.set(deviceId, `${device.name} didn't answer in ${STATES_TIMEOUT_MS / 1_000} s.`);
      }
    }));
    return mine.sort((a, b) => b.startedAt - a.startedAt).map((record) => {
      const now = live.get(record.threadId), heardHere = heard.get(record.threadId), away = offline.get(record.deviceId);
      const known = heardHere && heardHere.at > (record.heardAt ?? 0) ? heardHere : { state: record.state, at: record.heardAt ?? record.startedAt };
      return {
        threadId: record.threadId, title: deps.indexedTitle(record.threadId) ?? record.title, device: deviceName(record.deviceId), startedAt: record.startedAt,
        ...(now ? { state: now.state, ...(now.lastActivityAt ? { lastActivityAt: now.lastActivityAt } : {}) }
          : { state: known.state, knownAt: known.at, ...(away ? { offline: away } : {}) }),
      };
    });
  }

  const messages = createThreadMessages({ ...deps, families: saved });
  const workers = createWorkerThreads({ ...deps.workers, link, store, families: saved });
  const internalRoutes = (scope: {
    from: BotRecord; fromThreadId: string; origin: () => WorkOrigin;
    ownsThread: (botId: string, threadId: string) => boolean; startRefusal: () => string | null;
    ask: (request: AskFirstRequest) => Promise<AskFirstOutcome>;
    stopHandOffs: () => string[];
  }): RouteHandler =>
    async ({ req, res, path, method, json, readBody }) => {
      const messaging = path === "/api/internal/thread-messages";
      const working = path === "/api/internal/worker-threads";
      if (path !== "/api/internal/remote-threads" && !messaging && !working) return PASS;
      if (!scope.ownsThread(scope.from.id, scope.fromThreadId)) return json(res, 403, { error: "source conversation does not belong to sender" });
      if (messaging || working) {
        if (method !== "POST") return PASS;
        const body = await readBody(req, 200_000);
        if (working && body.action === "stop" && body.all === true) return json(res, 200, { text: await workers.stopAll(scope.from, scope.fromThreadId, scope.stopHandOffs) });
        const label = messages.label(scope.from.id, scope.fromThreadId);
        const acted = await workers.act(scope.from, scope.fromThreadId, label, scope.origin(), messaging ? { ...body, action: "message" } : body);
        if (acted.status === 200 && messaging && "label" in acted.body) {
          store.appendMessage(scope.fromThreadId, {
            role: "bot", kind: "activity",
            tool: { name: serverLine(conversationLanguage(scope.fromThreadId), "server.threadMessages.sent", { thread: acted.body.label, device: acted.body.device }), ok: true },
          });
        }
        if (acted.status !== 403 || !messaging) return json(res, acted.status, acted.body);
        const sent = await messages.send(scope.from, scope.fromThreadId, scope.origin(), body);
        const refused = sent.status === 403 || sent.status === 404;
        return json(res, refused ? 403 : sent.status, refused ? { error: notYoursToMessage(String(body.thread_id).trim()) } : sent.body);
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

  function keepUnder(bot: HostedBot, from: BotRecord, threadIds: string[]): void {
    const moving = (from.tasks ?? []).filter((task) => threadIds.includes(task.threadId));
    if (!moving.length) return;
    const archivedAt = Date.now();
    for (const task of moving) hostedBotRecord(bot, "", { ...task, modelSelection: task.modelSelection ?? from.modelSelection, archivedAt: task.archivedAt ?? archivedAt });
    saved.kept.push(...moving.map((task) => ({ threadId: task.threadId, bot })));
    store.patchBot(from.id, { tasks: (from.tasks ?? []).filter((task) => !threadIds.includes(task.threadId)) });
  }

  const hosts = (botId: string) => asBots.has(botId);
  const hostedBots = () => [...asBots.values()];
  const hostedDepth = (threadId: string) => saved.hosted.find((record) => record.threadId === threadId)?.depth;
  return { internalRoutes, personas, routes, slotOwner, toolScope, hostedFor, hostedDepth, hosts, hostedBots, keepUnder };
}
