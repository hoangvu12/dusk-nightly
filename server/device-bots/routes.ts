import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";

import { ATTACHMENTS_DIR, FILE_MIMES, imageMimeOf } from "../attachments.ts";
import { onJsonBody } from "../harness/http.ts";
import { runsOn } from "../bot-moves.ts";
import { livesOn, type MovedOut } from "../device-move/moved-out.ts";
import { ownerOrAdmin } from "../request-auth.ts";
import { PASS, type RouteContext, type RouteHandler } from "../routes/table.ts";
import { whyNotOnline, type DeviceLink } from "../device-link/link.ts";
import { notifyPhones, phoneFrame } from "../mobile/link.ts";
import { DeviceLinkError } from "../device-link/route.ts";
import { reorderStable } from "../../shared/bot-order.ts";
import { ON_DEVICE_PARAM, UPLOAD_THREAD_PARAM } from "../../shared/device-link.ts";
import type { SharedListGap } from "../../shared/home.ts";
import type { NotificationLogEntry } from "../../shared/notification.ts";
import { startHomeIndex, type HomeIndex } from "../home-index/device.ts";
import { botRow, groupRow, type BotRow, type IndexView, type ListedRow, type OwnRows, type ThreadRow } from "../home-index/rows.ts";
import type { BotRecord, Store, StoreChange } from "../store.ts";
import { APP_STREAM, appEvents, appRequest, appStreamRequest, ownRequest, OWN_ONLY_HEADER, RELAYED_FIELD, relayAnswer, THREAD_ROUTED_HEADER, type Loopback } from "./serve.ts";

type Wire = Record<string, unknown> & { id: string };
interface Chat { bots?: Wire[]; groups?: Wire[]; sections?: string[] }

const RELAYED_KINDS = new Set(["message", "message.patch", "thread", "runtime", "bot", "bot.deleted", "group", "group.deleted", "computer-control", "notifications.read"]);
const SNAPSHOT_MS = 4_000;
const POLL_WAIT_MS = 15_000;
const RETRY_MS = 2_000;
const REWRITE_MS = 30_000;
const KNOWN_NOTIFICATIONS = 2_000;
const INDEXED_CHANGES = new Set<StoreChange["type"]>(["bot", "bot.deleted", "group", "group.deleted", "thread.deleted"]);
const JSON_BODY_BYTES = 1_000_000;
const ATTACHED = /<attached-(?:image|file) path="([^"]+)" name="([^"]*)"/g;

type Task = { threadId?: unknown; hostedOn?: unknown };
const ownTasks = (owner: Wire): Task[] => (Array.isArray(owner.tasks) ? owner.tasks as Task[] : []).filter((task) => task.hostedOn === undefined);
const threadIds = (owner: Wire): string[] => [owner.threadId, owner.mainThreadId, ...ownTasks(owner).map((task) => task.threadId)]
  .filter((id): id is string => typeof id === "string");

export interface HostedHere {
  botOf(threadId: string): { botId: string } | undefined;
  hosts(botId: string): boolean;
  threads(): Array<{ botId: string; task: { threadId: string; title: string } }>;
}

function rawBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    req.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > JSON_BODY_BYTES) reject(Object.assign(new Error("too large to send to another device"), { status: 413 }));
      else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export function createDeviceBotRoutes(deps: { link: DeviceLink; broadcast: (payload: Record<string, unknown>, options?: { adminOnly?: boolean }) => void; here: (botId: string) => boolean;
  store: Pick<Store, "bots" | "reorderBots" | "onChange">; own: Loopback; home(): string | null; chosenHome(): string | null;
  hostedHere: HostedHere; localBot(id: string): object | null; movedOut(botId: string): MovedOut | null }):
  { routes: RouteHandler; index: HomeIndex; botsElsewhere(): BotRow[]; shapeFrame(payload: Record<string, unknown>): Record<string, unknown> | null } {
  const { link, broadcast, here, store, hostedHere } = deps;
  const onlineOthers = () => new Set(link.devices().filter((device) => !device.self && device.online).map((device) => device.id));
  const isOnline = (deviceId: string) => onlineOthers().has(deviceId);
  const movedAway = (botId: string) => (store.bots.some((bot) => bot.id === botId) ? null : deps.movedOut(botId));
  let shownOnline = new Set<string>();
  const following = new Set<string>();
  const owners = { bots: new Map<string, string>(), groups: new Map<string, string>(), threads: new Map<string, string>() };
  const threadBots = new Map<string, string>();
  const inboxLines = new Map<string, string>();
  const notificationOwners = new Map<string, string>();
  const holders = new Map<string, string>();
  const hostedRows = new Map<string, ThreadRow>();
  const hostedTasks = new Map<string, Task[]>();

  const elsewhere = (bot: Wire, owner: string): Wire => bot.defaultBot && owner !== deps.chosenHome() ? { ...bot, defaultBot: undefined, sidebarHidden: true } : bot;

  const hostedMap = (view: IndexView | null) => {
    const byBot = new Map<string, Task[]>();
    for (const row of view?.threads ?? []) {
      if (row.hostedTask) byBot.set(row.botId, [...byBot.get(row.botId) ?? [], { ...row.hostedTask, hostedOn: row.owner }]);
    }
    return byBot;
  };

  function withHosted(bot: Wire): Wire {
    const own = new Map<unknown, Task>(hostedHere.threads().map(({ task }) => [task.threadId, task]));
    const hosted = hostedTasks.get(bot.id)?.map((task) => (task.hostedOn === link.id ? { ...own.get(task.threadId) ?? task, hostedOn: link.id } : task));
    if (!hosted) return bot;
    const ids = new Set(hosted.map((task) => task.threadId));
    const tasks = (Array.isArray(bot.tasks) ? bot.tasks as Task[] : []).filter((task) => !ids.has(task.threadId));
    return { ...bot, tasks: [...tasks, ...hosted] };
  }

  const ownerMaps = (view: IndexView | null) => {
    for (const map of [...Object.values(owners), threadBots]) map.clear();
    for (const bot of view?.bots ?? []) {
      if (bot.owner === link.id) continue;
      owners.bots.set(bot.id, bot.owner);
      for (const id of threadIds(bot)) { owners.threads.set(id, bot.owner); threadBots.set(id, bot.id); }
    }
    for (const group of view?.groups ?? []) {
      if (group.owner === link.id) continue;
      owners.groups.set(group.id, group.owner);
      for (const id of threadIds(group)) owners.threads.set(id, group.owner);
    }
    hostedRows.clear();
    for (const row of view?.threads ?? []) {
      if (!row.hostedTask) continue;
      hostedRows.set(row.id, row);
      if (row.owner !== link.id) owners.threads.set(row.id, row.owner);
    }
  };

  const shown = ({ owner, ...row }: ListedRow): Wire => ({ ...elsewhere(row, owner), chiefOfStaff: undefined, deviceOffline: !isOnline(owner), fromIndex: true });
  const remoteBots = (view: IndexView | null) => (view?.bots ?? []).filter((row) => row.owner !== link.id && !here(row.id));
  const remoteGroups = (view: IndexView | null) => (view?.groups ?? []).filter((row) => row.owner !== link.id);
  const inOrder = <T extends { id: string }>(bots: readonly T[], view: IndexView | null) => reorderStable(bots, view?.order ?? []);
  const everyBot = (view: IndexView | null) => inOrder([...store.bots.filter((bot) => here(bot.id)), ...remoteBots(view)].map(({ id }) => ({ id })), view);

  const showOrder = (botIds: string[]) => {
    const local = botIds.filter(here);
    if (local.join() !== store.bots.filter((bot) => here(bot.id)).map((bot) => bot.id).join()) store.reorderBots(local);
    broadcast({ kind: "bots.order", botIds });
  };

  function indexChanged(view: IndexView | null, before: IndexView | null): void {
    ownerMaps(view);
    if (!view) return;
    const hosted = hostedMap(view);
    const moved = [...new Set([...hosted.keys(), ...hostedTasks.keys()])].filter((botId) => JSON.stringify(hosted.get(botId)) !== JSON.stringify(hostedTasks.get(botId)));
    hostedTasks.clear();
    for (const [botId, tasks] of hosted) hostedTasks.set(botId, tasks);
    for (const botId of moved) {
      const row = here(botId) ? null : remoteBots(view).find((one) => one.id === botId);
      const bot = row ? shown(row) : deps.localBot(botId);
      if (bot) broadcast({ kind: "bot", bot, ...(row ? { [RELAYED_FIELD]: row.owner } : {}) });
    }
    const now = new Set([...remoteBots(view)].map((row) => row.id));
    for (const gone of remoteBots(before).filter((row) => !now.has(row.id))) broadcast({ kind: "bot.deleted", botId: gone.id, [RELAYED_FIELD]: gone.owner });
    for (const row of remoteBots(view)) {
      const was = before?.bots.find((one) => one.id === row.id);
      if (JSON.stringify(was) !== JSON.stringify(row)) broadcast({ kind: "bot", bot: shown(row), [RELAYED_FIELD]: row.owner });
    }
    if (JSON.stringify(view.order) !== JSON.stringify(before?.order)) showOrder(everyBot(view).map((bot) => bot.id));
    if (JSON.stringify(view.sections) !== JSON.stringify(before?.sections)) broadcast({ kind: "sections", sections: view.sections });
  }

  async function ownRows(): Promise<OwnRows> {
    const answer = await ownRequest(deps.own, { method: "GET", path: "/api/bots?messages=0" });
    if (answer.status !== 200) throw new Error(`/api/bots answered ${answer.status}`);
    const chat = JSON.parse(Buffer.from(answer.body, "base64").toString("utf8")) as Chat;
    const bots = (chat.bots ?? []).filter((bot) => here(bot.id)).map((bot) => botRow.parse({ ...bot, owner: link.id }));
    const groups = (chat.groups ?? []).map((group) => groupRow.parse({ ...group, owner: link.id }));
    const titleOf = (owner: Wire, threadId: string) =>
      (Array.isArray(owner.tasks) ? owner.tasks.find((task: { threadId?: unknown }) => task.threadId === threadId)?.title : undefined) ?? String(owner.name ?? "");
    const threads: ThreadRow[] = [...bots, ...groups].flatMap((owner) => threadIds(owner).map((id) => ({ id, owner: link.id, botId: owner.id, title: titleOf(owner, id) })));
    for (const { botId, task } of hostedHere.threads()) threads.push({ id: task.threadId, owner: link.id, botId, title: task.title, hostedTask: task });
    return { bots, groups, threads };
  }

  const index = startHomeIndex({ link, home: deps.home, ownRows, changed: indexChanged });
  store.onChange((change) => { if (INDEXED_CHANGES.has(change.type)) index.writeOwnRowsSoon(); });

  const announce = (deviceId: string) => {
    if (listGap()) return;
    for (const row of remoteBots(index.lastRead()).filter((one) => one.owner === deviceId)) broadcast({ kind: "bot", bot: shown(row), [RELAYED_FIELD]: deviceId });
    for (const row of remoteGroups(index.lastRead()).filter((one) => one.owner === deviceId)) broadcast({ kind: "group", group: shown(row), [RELAYED_FIELD]: deviceId });
  };

  async function ask(deviceId: string, method: string, path: string, timeoutMs = 30_000) {
    const answer = await link.call(deviceId, appRequest, { method, path }, { timeoutMs });
    return { ...answer, bytes: Buffer.from(answer.body, "base64") };
  }
  async function askJson<T>(deviceId: string, path: string, timeoutMs = SNAPSHOT_MS): Promise<T> {
    const answer = await ask(deviceId, "GET", path, timeoutMs);
    if (answer.status !== 200) throw new Error(`${path} answered ${answer.status}`);
    return JSON.parse(answer.bytes.toString("utf8")) as T;
  }

  function ownedNotification(id: string, deviceId: string): void {
    notificationOwners.delete(id);
    notificationOwners.set(id, deviceId);
    if (notificationOwners.size > KNOWN_NOTIFICATIONS) notificationOwners.delete(notificationOwners.keys().next().value!);
  }

  function relayNotify(deviceId: string, { pushedTo, phones: _theirPhones, ...frame }: Record<string, unknown>): void {
    const notification = frame.notification as NotificationLogEntry;
    ownedNotification(notification.id, deviceId);
    const pushesHere = deps.home() === link.id;
    broadcast({ ...frame, ...(pushesHere ? phoneFrame(notification, { adminOnly: true }) : {}), [RELAYED_FIELD]: deviceId }, { adminOnly: true });
    if (pushesHere) notifyPhones(notification, { adminOnly: true, relayedPushedTo: Array.isArray(pushedTo) ? pushedTo : [] });
  }

  function relay(deviceId: string, payload: Record<string, unknown>): void {
    const kind = String(payload.kind);
    if (listGap()) return;
    if (kind === "notify") return relayNotify(deviceId, payload);
    if (!RELAYED_KINDS.has(kind)) return;
    if (kind === "bot") {
      const bot = payload.bot as Wire & Pick<BotRecord, "movedTo">;
      if (here(bot.id) || !runsOn(bot, deviceId)) return;
      owners.bots.set(bot.id, deviceId);
      for (const id of threadIds(bot)) { owners.threads.set(id, deviceId); threadBots.set(id, bot.id); }
      broadcast({ ...payload, bot: { ...elsewhere(bot, deviceId), chiefOfStaff: undefined, deviceOffline: false }, [RELAYED_FIELD]: deviceId });
      return;
    }
    const listedOwner = kind === "bot.deleted" ? owners.bots.get(String(payload.botId)) : undefined;
    if (listedOwner && listedOwner !== deviceId) return;
    if (kind === "group") owners.groups.set((payload.group as Wire).id, deviceId);
    const hostedThere = typeof payload.threadId === "string" && hostedRows.get(payload.threadId)?.owner === deviceId;
    const about = typeof payload.botId === "string" ? payload.botId : typeof payload.threadId === "string" ? threadBots.get(payload.threadId) : undefined;
    if (typeof payload.threadId === "string") owners.threads.set(payload.threadId, deviceId);
    if (hostedThere || !about || !here(about)) broadcast({ ...payload, [RELAYED_FIELD]: deviceId });
  }

  async function follow(deviceId: string): Promise<void> {
    let stream: string | null = null;
    let after = 0;
    for (;;) {
      try {
        const answer: { stream: string; reset: boolean; last: number; frames: Array<{ payload: Record<string, unknown> }> } =
          await link.call(deviceId, appEvents, { stream, after, waitMs: POLL_WAIT_MS }, { timeoutMs: POLL_WAIT_MS + 5_000 });
        stream = answer.stream;
        after = answer.last;
        for (const frame of answer.frames) relay(deviceId, frame.payload);
      } catch {
        stream = null;
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
  }

  const listGap = () => (link.devices().some((device) => !device.self) ? index.gap() : null);
  let shownGap: SharedListGap = null;
  const tick = () => {
    const known = [...link.devices().filter((device) => !device.self).map((device) => device.id), ...(index.lastRead()?.devices ?? []).map((device) => device.id)];
    for (const deviceId of new Set(known)) {
      if (deviceId === link.id || following.has(deviceId)) continue;
      following.add(deviceId);
      void follow(deviceId);
    }
    const nowOnline = onlineOthers();
    for (const deviceId of new Set([...nowOnline, ...shownOnline])) if (nowOnline.has(deviceId) !== shownOnline.has(deviceId)) announce(deviceId);
    shownOnline = nowOnline;
    const gap = listGap();
    if (gap === shownGap) return;
    const view = index.lastRead();
    if (gap) {
      for (const row of remoteBots(view)) broadcast({ kind: "bot.deleted", botId: row.id, [RELAYED_FIELD]: row.owner });
      for (const row of remoteGroups(view)) broadcast({ kind: "group.deleted", groupId: row.id, [RELAYED_FIELD]: row.owner });
    } else for (const deviceId of new Set([...remoteBots(view), ...remoteGroups(view)].map((row) => row.owner))) announce(deviceId);
    broadcast({ kind: "sharedList", gap });
    shownGap = gap;
  };
  setInterval(tick, RETRY_MS).unref();
  setInterval(() => index.writeOwnRowsSoon(), REWRITE_MS).unref();
  tick();

  async function sendStream(deviceId: string, method: string, path: string, headers: IncomingMessage["headers"], body?: Readable) {
    try {
      return await link.rawRequest(deviceId, APP_STREAM, { headers: appStreamRequest(method, path, headers), body });
    } catch (error) {
      body?.destroy();
      throw error;
    }
  }

  async function handOver(deviceId: string, local: string, name: string): Promise<string> {
    if (dirname(local) !== ATTACHMENTS_DIR || !/^[\w-]+\.\w+$/.test(basename(local)) || !existsSync(local)) return local;
    const file = await open(local);
    const [{ size }, { buffer, bytesRead }] = await Promise.all([file.stat(), file.read(Buffer.alloc(12), 0, 12, 0)]).finally(() => file.close());
    const image = imageMimeOf(buffer.subarray(0, bytesRead));
    const mime = image ?? Object.keys(FILE_MIMES).find((one) => FILE_MIMES[one] === extname(local)) ?? "text/plain";
    const uploadId = randomUUID();
    const path = image ? `/api/attachments?uploadId=${uploadId}` : `/api/files?name=${encodeURIComponent(name)}&uploadId=${uploadId}`;
    const answer = await sendStream(deviceId, "POST", path, { "content-type": mime, "content-length": String(size) }, createReadStream(local));
    const reply = JSON.parse(await text(answer)) as { path?: string; error?: string };
    if (answer.statusCode !== 201 || !reply.path) throw Object.assign(new Error(reply.error ?? `${name} could not be sent to the other device`), { status: answer.statusCode });
    return reply.path;
  }

  async function withAttachmentsThere(deviceId: string, body: Buffer): Promise<Buffer> {
    const message = JSON.parse(body.toString("utf8")) as { text?: unknown };
    if (typeof message.text !== "string") return body;
    let text = message.text;
    for (const [tag, local, name] of message.text.matchAll(ATTACHED)) text = text.replace(tag, tag.replace(local!, await handOver(deviceId, local!, name!)));
    return text === message.text ? body : Buffer.from(JSON.stringify({ ...message, text }));
  }

  async function forward(deviceId: string, { req, res, url, method }: RouteContext, read?: Buffer): Promise<void> {
    try {
      const hasBody = method !== "GET" && method !== "HEAD";
      const message = hasBody && url.pathname.endsWith("/messages") && String(req.headers["content-type"]).startsWith("application/json");
      const raw = read ?? (message ? await rawBody(req) : undefined);
      const sent = raw && message ? await withAttachmentsThere(deviceId, raw) : raw;
      const body = sent ? Readable.from(sent) : hasBody ? req : undefined;
      const answer = await sendStream(deviceId, method, `${url.pathname}${url.search}`, sent ? { ...req.headers, "content-length": String(sent.length) } : req.headers, body);
      relayAnswer(answer, res);
    } catch (error) {
      if (res.headersSent) throw error;
      if (req.destroyed && !req.complete) return void res.destroy();
      const status = Number(Reflect.get(Object(error), "status")) || 502;
      const why = whyNotOnline(link.devices().find((device) => device.id === deviceId) ?? { name: "That device" });
      const offline = status >= 502;
      const offlineReason = method === "GET" || method === "HEAD" ? why : `${why.slice(0, -1)}, so nothing was changed.`;
      res.writeHead(status === 413 ? 413 : offline ? 503 : 502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: offline ? offlineReason : error instanceof Error ? error.message : String(error) }));
    }
  }

  async function fromOthers<T>(path: string): Promise<Map<string, T>> {
    const read = await Promise.all([...onlineOthers()].map(async (deviceId) => [deviceId, await askJson<T>(deviceId, path).catch(() => null)] as const));
    return new Map(read.filter((entry): entry is readonly [string, Awaited<T>] => entry[1] !== null));
  }

  function mergedChat({ res }: RouteContext): typeof PASS {
    const gap = listGap();
    const view = gap ? null : index.lastRead();
    onJsonBody(res, (body) => {
      const chat = body as Chat;
      if (!Array.isArray(chat?.bots)) return body;
      const emptyTranscript = { messages: [], hasMore: false, activeLeafId: null };
      const bots = remoteBots(view).map((row) => ({ ...shown(row), ...emptyTranscript }));
      const runElsewhere = new Set(bots.map((bot) => bot.id));
      return {
        ...chat,
        bots: inOrder([...chat.bots.filter((bot) => !runElsewhere.has(bot.id)), ...bots].map(withHosted), view),
        groups: [...(chat.groups ?? []), ...remoteGroups(view).map((row) => ({ ...shown(row), ...emptyTranscript }))],
        sections: view?.sections ?? chat.sections,
        sharedList: gap,
      };
    });
    return PASS;
  }

  async function transcripts(ctx: RouteContext): Promise<typeof PASS | void> {
    const wanted = (ctx.url.searchParams.get("threads") ?? "").split(",").filter(Boolean);
    const byDevice = new Map<string, string[]>();
    for (const id of wanted) {
      const deviceId = owners.threads.get(id);
      if (deviceId) byDevice.set(deviceId, [...byDevice.get(deviceId) ?? [], id]);
    }
    if (!byDevice.size) return PASS;
    const limit = ctx.url.searchParams.get("limit");
    const remote = (await Promise.all([...byDevice].map(([deviceId, ids]) =>
      askJson<{ threads: unknown[] }>(deviceId, `/api/transcripts?${limit ? `limit=${limit}&` : ""}threads=${ids.join(",")}`).then((answer) => answer.threads, () => [])))).flat();
    const local = wanted.filter((id) => !owners.threads.has(id));
    if (!local.length) return ctx.json(ctx.res, 200, { threads: remote });
    ctx.url.searchParams.set("threads", local.join(","));
    onJsonBody(ctx.res, (body) => ({ ...(body as object), threads: [...((body as { threads?: unknown[] }).threads ?? []), ...remote] }));
    return PASS;
  }

  async function inbox({ url, res }: RouteContext): Promise<typeof PASS> {
    const answers = await fromOthers<{ rows?: Array<{ id: string; at: number }>; count?: number }>(url.pathname);
    if (url.pathname === "/api/inbox/count") {
      onJsonBody(res, (body) => ({ ...(body as object), count: [...answers.values()].reduce((sum, answer) => sum + (answer.count ?? 0), (body as { count?: number }).count ?? 0) }));
      return PASS;
    }
    const rows = [...answers].flatMap(([deviceId, view]) => (view.rows ?? []).map((row) => { inboxLines.set(row.id, deviceId); return row; }));
    onJsonBody(res, (body) => {
      const view = body as { rows?: Array<{ at: number }> };
      return Array.isArray(view.rows) ? { ...view, rows: [...view.rows, ...rows].sort((a, b) => b.at - a.at) } : body;
    });
    return PASS;
  }

  async function notifications({ url, res }: RouteContext): Promise<typeof PASS> {
    const answers = await fromOthers<{ notifications?: NotificationLogEntry[] }>(url.pathname);
    const theirs = [...answers].flatMap(([deviceId, view]) => (view.notifications ?? []).map((entry) => { ownedNotification(entry.id, deviceId); return entry; }));
    onJsonBody(res, (body) => {
      const view = body as { notifications?: NotificationLogEntry[] };
      return Array.isArray(view.notifications) ? { ...view, notifications: [...view.notifications, ...theirs].sort((a, b) => b.at - a.at) } : body;
    });
    return PASS;
  }

  async function readAllElsewhere(path: string): Promise<typeof PASS> {
    await Promise.all([...onlineOthers()].map((deviceId) => ask(deviceId, "POST", path).catch(() => null)));
    return PASS;
  }

  async function markLine(deviceId: string, { res, path, json }: RouteContext): Promise<void> {
    const answer = await ask(deviceId, "POST", path).catch(() => null);
    if (!answer) return json(res, 502, { error: "That device did not answer." });
    res.writeHead(answer.status, { "content-type": answer.type });
    res.end(answer.status === 200 ? JSON.stringify({ marked: true }) : answer.bytes);
  }

  async function needsYou({ url, res }: RouteContext): Promise<typeof PASS> {
    const items = [...(await fromOthers<{ items?: unknown[]; needsYou?: unknown[] }>(`${url.pathname}${url.search}`)).values()]
      .flatMap((answer) => answer.items ?? answer.needsYou ?? []);
    onJsonBody(res, (body) => {
      const answer = body as { items?: unknown[]; needsYou?: unknown[] };
      if (Array.isArray(answer.items)) return { ...answer, items: [...answer.items, ...items] };
      if (Array.isArray(answer.needsYou)) return { ...answer, needsYou: [...answer.needsYou, ...items] };
      return body;
    });
    return PASS;
  }

  async function reorder({ req, res, json, readBody }: RouteContext): Promise<void> {
    const body = await readBody(req);
    const botIds: unknown = body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).every((key) => key === "botIds")
      ? (body as { botIds?: unknown }).botIds : undefined;
    if (!Array.isArray(botIds) || !botIds.length || botIds.some((id) => typeof id !== "string" || !id) || new Set(botIds).size !== botIds.length) {
      return json(res, 400, { error: "botIds must be a non-empty array of distinct bot ids" });
    }
    try {
      await index.placeBotsKeepingOthers(botIds as string[]);
    } catch (error) {
      if (error instanceof DeviceLinkError && error.status === 400) return json(res, 400, { error: error.message });
      return json(res, 503, { error: "Home can't be reached, so the order can't be saved." });
    }
    return json(res, 200, { botIds: everyBot(index.lastRead()).map((bot) => bot.id) });
  }

  async function fromHolder(name: string, { req, res, method, path }: RouteContext): Promise<typeof PASS | void> {
    const known = holders.get(name);
    const others = [...onlineOthers()];
    const answers = await Promise.all((known ? [known] : others).map((deviceId) =>
      sendStream(deviceId, method, path, req.headers).then((answer) => ({ deviceId, answer }), () => null)));
    const found = answers.find((entry) => entry && entry.answer.statusCode !== 404);
    for (const entry of answers) if (entry && entry !== found) entry.answer.resume();
    if (!found) return PASS;
    holders.set(name, found.deviceId);
    relayAnswer(found.answer, res);
  }

  function hostOf(botId: string, threadId: string): string | undefined {
    if (hostedHere.botOf(threadId)?.botId === botId) return link.id;
    const row = hostedRows.get(threadId);
    return row && row.botId === botId && row.owner !== link.id ? row.owner : undefined;
  }

  function asHostedBot(botId: string, hosted: Wire): Wire {
    const row = here(botId) ? null : remoteBots(index.lastRead()).find((one) => one.id === botId);
    const bot = row ? shown(row) : deps.localBot(botId) as Wire | null;
    const { threadId, messages, hasMore, activeLeafId } = hosted;
    return { ...(bot ? withHosted(bot) : {}), id: botId, threadId, messages, hasMore, activeLeafId };
  }

  async function answerHere(ctx: RouteContext, path: string, body: Buffer | undefined, botId?: string): Promise<void> {
    const answer = await ownRequest(deps.own, { method: ctx.method, path, ...(ctx.req.headers["content-type"] ? { type: ctx.req.headers["content-type"] } : {}), ...(body?.length ? { body: body.toString("base64") } : {}) }, true);
    let bytes = Buffer.from(answer.body, "base64");
    if (botId && answer.type.startsWith("application/json")) {
      const { bot, ...rest } = JSON.parse(bytes.toString("utf8")) as { bot?: Wire };
      if (bot && !here(bot.id)) bytes = Buffer.from(JSON.stringify({ ...rest, bot: asHostedBot(botId, bot) }));
    }
    ctx.res.writeHead(answer.status, { "content-type": answer.type });
    ctx.res.end(bytes);
  }

  async function routeByThread(ctx: RouteContext): Promise<typeof PASS | void> {
    const asked = /^\/api\/bots\/([^/]+)(\/.*)$/.exec(ctx.path);
    if (!asked) return PASS;
    const botId = decodeURIComponent(asked[1]!);
    if (!hostedTasks.has(botId) && !hostedHere.hosts(botId)) return PASS;
    const inPath = /^\/tasks\/([^/]+)/.exec(asked[2]!)?.[1];
    let threadId: unknown = inPath === undefined ? undefined : decodeURIComponent(inPath);
    let body: Buffer | undefined;
    if (threadId === undefined) {
      if (ctx.method === "GET" || ctx.method === "HEAD" || !String(ctx.req.headers["content-type"]).startsWith("application/json")) return PASS;
      body = await rawBody(ctx.req);
      try { threadId = (JSON.parse(body.toString("utf8")) as { threadId?: unknown }).threadId; } catch {}
    }
    const host = typeof threadId === "string" ? hostOf(botId, threadId) : undefined;
    const ownOnly = Boolean(ctx.req.headers[OWN_ONLY_HEADER]);
    if (host === link.id) return answerHere(ctx, `${ctx.path}${ctx.url.search}`, body, botId);
    if (host && !ownOnly) return forward(host, ctx, body);
    if (!body) return PASS;
    const owner = ownOnly || here(botId) ? undefined : owners.bots.get(botId);
    return owner ? forward(owner, ctx, body) : answerHere(ctx, `${ctx.path}${ctx.url.search}`, body);
  }

  function shapeFrame(payload: Record<string, unknown>): Record<string, unknown> | null {
    if (payload.kind === "bot.deleted" && !payload[RELAYED_FIELD] && movedAway(String(payload.botId))) {
      const row = listGap() ? undefined : remoteBots(index.lastRead()).find((one) => one.id === payload.botId);
      return row ? { kind: "bot", bot: withHosted(shown(row)), [RELAYED_FIELD]: row.owner } : null;
    }
    if (payload.kind !== "bot") return payload;
    const bot = payload.bot as Wire;
    if (payload[RELAYED_FIELD] || here(bot.id)) return { ...payload, bot: withHosted(bot) };
    if (hostedHere.hosts(bot.id)) return null;
    const row = listGap() ? undefined : remoteBots(index.lastRead()).find((one) => one.id === bot.id);
    return row ? { kind: "bot", bot: withHosted(shown(row)), [RELAYED_FIELD]: row.owner } : { ...payload, bot: withHosted(bot) };
  }

  function livesElsewhere({ res, path, json }: RouteContext): typeof PASS | void {
    const botId = /^\/api\/bots\/([^/]+)/.exec(path)?.[1];
    const entry = botId ? movedAway(decodeURIComponent(botId)) : null;
    if (!entry) return PASS;
    return json(res, 409, { error: livesOn(entry, link.devices().find((device) => device.id === entry.to)?.name ?? entry.to) });
  }

  const routes: RouteHandler = async (ctx) => {
    const { req, path, method, auth } = ctx;
    if (!path.startsWith("/api/") || !ownerOrAdmin(auth)) return PASS;
    if (!req.headers[THREAD_ROUTED_HEADER] && (await routeByThread(ctx)) !== PASS) return;
    if (req.headers[OWN_ONLY_HEADER]) return livesElsewhere(ctx);
    const stored = /^\/api\/attachments\/([\w.-]+)$/.exec(path)?.[1];
    if (stored && (method === "GET" || method === "HEAD") && !existsSync(join(ATTACHMENTS_DIR, stored))) return fromHolder(stored, ctx);
    const uploading = method === "POST" && (path === "/api/attachments" || path === "/api/files");
    const uploadFor = uploading || (method === "DELETE" && stored) ? ctx.url.searchParams.get(UPLOAD_THREAD_PARAM) : null;
    const uploadHost = uploadFor && !here(threadBots.get(uploadFor) ?? uploadFor) ? owners.threads.get(uploadFor) : undefined;
    if (uploadHost && uploadHost !== link.id) return forward(uploadHost, ctx);
    if (path === "/api/bots/order" && method === "PUT" && deps.home()) return reorder(ctx);
    const owned = /^\/api\/(bots|groups|threads)\/([^/]+)/.exec(path);
    const id = owned ? decodeURIComponent(owned[2]!) : undefined;
    const runsHere = id !== undefined && here(owned![1] === "threads" ? threadBots.get(id) ?? id : id);
    const deviceId = (owned && !runsHere ? owners[owned[1] as keyof typeof owners].get(id!) ?? (owned[1] === "bots" ? movedAway(id!)?.to : undefined) : undefined) ?? ctx.url.searchParams.get(ON_DEVICE_PARAM);
    if (deviceId && deviceId !== link.id) return forward(deviceId, ctx);
    const lineDevice = inboxLines.get(/^\/api\/inbox\/([\w-]+)\/(?:read|done)$/.exec(path)?.[1] ?? "");
    if (lineDevice && method === "POST") return markLine(lineDevice, ctx);
    const notificationDevice = notificationOwners.get(/^\/api\/notifications\/([\w-]+)\/read$/.exec(path)?.[1] ?? "");
    if (notificationDevice && method === "POST") return forward(notificationDevice, ctx);
    if (path === "/api/notifications/read-all" && method === "POST") return readAllElsewhere(path);
    if (method !== "GET") return PASS;
    if (path === "/api/bots") return mergedChat(ctx);
    if (path === "/api/transcripts") return transcripts(ctx);
    if (path === "/api/inbox" || path === "/api/inbox/count") return inbox(ctx);
    if (path === "/api/notifications") return notifications(ctx);
    if (path === "/api/needs-you" || path === "/api/today") return needsYou(ctx);
    return PASS;
  };
  return { routes, index, shapeFrame, botsElsewhere: () => (listGap() ? [] : remoteBots(index.lastRead())) };
}
