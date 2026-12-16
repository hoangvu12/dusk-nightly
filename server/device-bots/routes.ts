import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";

import { writeFileAtomicIfChanged } from "../atomic.ts";
import { ATTACHMENTS_DIR, FILE_MIMES, imageMimeOf } from "../attachments.ts";
import { onJsonBody } from "../harness/http.ts";
import { ownerOrAdmin } from "../request-auth.ts";
import { PASS, type RouteContext, type RouteHandler } from "../routes/table.ts";
import type { DeviceLink } from "../device-link/link.ts";
import { reorderStable } from "../../shared/bot-order.ts";
import { ON_DEVICE_PARAM } from "../../shared/device-link.ts";
import { botOrder, type SharedDoc } from "../home/docs.ts";
import type { Store } from "../store.ts";
import { appEvents, appRequest, OWN_ONLY_HEADER, RELAYED_FIELD } from "./serve.ts";

type Wire = Record<string, unknown> & { id: string };
interface Chat { bots?: Wire[]; groups?: Wire[]; sections?: string[]; botQueuedMessages?: Record<string, unknown>; computerControl?: Record<string, unknown>; loadedThreads?: string[] }
interface Held { bots: Wire[]; groups: Wire[] }

const RELAYED_KINDS = new Set(["message", "message.patch", "thread", "runtime", "bot", "bot.deleted", "group", "group.deleted", "computer-control"]);
const SNAPSHOT_MS = 4_000;
const POLL_WAIT_MS = 15_000;
const RETRY_MS = 2_000;
const MAX_FORWARD_BYTES = 700_000;
const ATTACHED = /<attached-(?:image|file) path="([^"]+)" name="([^"]*)"/g;

const threadIds = (owner: Wire): string[] => [owner.threadId, owner.mainThreadId, ...(Array.isArray(owner.tasks) ? owner.tasks.map((task: { threadId?: unknown }) => task.threadId) : [])]
  .filter((id): id is string => typeof id === "string");

const elsewhere = (bot: Wire): Wire => bot.defaultBot ? { ...bot, defaultBot: undefined, sidebarHidden: true } : bot;

function asOtherDeviceBot(bot: Wire): Wire {
  const { messages: _messages, previewMessages: _preview, hasMore: _hasMore, chiefOfStaff: _chief, ...kept } = elsewhere(bot);
  return kept as Wire;
}

function rawBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    req.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_FORWARD_BYTES) reject(Object.assign(new Error("too large to send to another device"), { status: 413 }));
      else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export function createDeviceBotRoutes(deps: { link: DeviceLink; dataDir: string; broadcast: (payload: Record<string, unknown>) => void; here: (botId: string) => boolean;
  store: Pick<Store, "bots" | "reorderBots"> }): { routes: RouteHandler; botOrder: SharedDoc } {
  const { link, broadcast, here, store } = deps;
  const file = join(deps.dataDir, "device-bots.json");
  const held = new Map<string, Held>(Object.entries(((): Record<string, Held> => {
    try { return JSON.parse(readFileSync(file, "utf8")) as Record<string, Held>; } catch { return {}; }
  })()));
  const online = new Set<string>();
  const following = new Set<string>();
  const owners = { bots: new Map<string, string>(), groups: new Map<string, string>(), threads: new Map<string, string>() };
  const threadBots = new Map<string, string>();
  const inboxLines = new Map<string, string>();

  const index = () => {
    for (const map of [...Object.values(owners), threadBots]) map.clear();
    for (const [deviceId, { bots, groups }] of held) {
      for (const bot of bots) { owners.bots.set(bot.id, deviceId); for (const id of threadIds(bot)) { owners.threads.set(id, deviceId); threadBots.set(id, bot.id); } }
      for (const group of groups) { owners.groups.set(group.id, deviceId); for (const id of threadIds(group)) owners.threads.set(id, deviceId); }
    }
  };
  const withoutSouls = (holding: Held): Held => ({ ...holding, bots: holding.bots.map(({ soul: _soul, ...bot }) => bot as Wire) });
  const save = () => { index(); writeFileAtomicIfChanged(file, `${JSON.stringify(Object.fromEntries([...held].map(([deviceId, holding]) => [deviceId, withoutSouls(holding)])))}\n`); };
  index();

  const everyBot = () => order.sort([...store.bots.filter((bot) => here(bot.id)).map((bot) => bot.id),
    ...[...held.values()].flatMap((holding) => holding.bots.map((bot) => bot.id)).filter((id) => !here(id))].map((id) => ({ id })));
  const order = botOrder({ dataDir: deps.dataDir, changed: () => showOrder(everyBot().map((bot) => bot.id)) });
  const showOrder = (botIds: string[]) => {
    const local = botIds.filter(here);
    if (local.join() !== store.bots.filter((bot) => here(bot.id)).map((bot) => bot.id).join()) store.reorderBots(local);
    broadcast({ kind: "bots.order", botIds });
  };

  const shown = (bot: Wire, deviceId: string) => ({ ...bot, deviceOffline: !online.has(deviceId) });
  const upsert = (deviceId: string, kind: keyof Held, entry: Wire) => {
    const holding = held.get(deviceId) ?? { bots: [], groups: [] };
    holding[kind] = [...holding[kind].filter((one) => one.id !== entry.id), entry];
    held.set(deviceId, holding);
    save();
  };
  const remove = (deviceId: string, kind: keyof Held, id: string) => {
    const holding = held.get(deviceId);
    if (!holding) return;
    holding[kind] = holding[kind].filter((one) => one.id !== id);
    save();
  };

  async function ask(deviceId: string, method: string, path: string, options: { body?: Buffer; type?: string; timeoutMs?: number } = {}) {
    const answer = await link.call(deviceId, appRequest, { method, path, ...(options.type ? { type: options.type } : {}), ...(options.body?.length ? { body: options.body.toString("base64") } : {}) },
      { timeoutMs: options.timeoutMs ?? 30_000 });
    return { ...answer, bytes: Buffer.from(answer.body, "base64") };
  }
  async function askJson<T>(deviceId: string, path: string, timeoutMs = SNAPSHOT_MS): Promise<T> {
    const answer = await ask(deviceId, "GET", path, { timeoutMs });
    if (answer.status !== 200) throw new Error(`${path} answered ${answer.status}`);
    return JSON.parse(answer.bytes.toString("utf8")) as T;
  }

  const announce = (deviceId: string) => {
    for (const bot of (held.get(deviceId)?.bots ?? []).filter((one) => !here(one.id))) broadcast({ kind: "bot", bot: shown(bot, deviceId), [RELAYED_FIELD]: deviceId });
    for (const group of held.get(deviceId)?.groups ?? []) broadcast({ kind: "group", group: shown(group, deviceId), [RELAYED_FIELD]: deviceId });
  };
  const wentOffline = (deviceId: string) => {
    if (online.delete(deviceId)) announce(deviceId);
  };

  async function reread(deviceId: string): Promise<void> {
    const chat = await askJson<Chat>(deviceId, "/api/bots?messages=0");
    const before = held.get(deviceId)?.bots ?? [];
    const bots = (chat.bots ?? []).map(asOtherDeviceBot);
    held.set(deviceId, { bots, groups: (chat.groups ?? []).map(asOtherDeviceBot) });
    save();
    online.add(deviceId);
    for (const gone of before.filter((bot) => !here(bot.id) && !bots.some((now) => now.id === bot.id))) broadcast({ kind: "bot.deleted", botId: gone.id, [RELAYED_FIELD]: deviceId });
    announce(deviceId);
  }

  function relay(deviceId: string, payload: Record<string, unknown>): void {
    const kind = String(payload.kind);
    if (!RELAYED_KINDS.has(kind)) return;
    const about = kind === "bot" ? (payload.bot as Wire).id : typeof payload.botId === "string" ? payload.botId : typeof payload.threadId === "string" ? threadBots.get(payload.threadId) : undefined;
    const shownHere = !about || !here(about);
    if (kind === "bot") {
      upsert(deviceId, "bots", asOtherDeviceBot(payload.bot as Wire));
      if (shownHere) broadcast({ ...payload, bot: { ...elsewhere(payload.bot as Wire), chiefOfStaff: undefined, deviceOffline: false }, [RELAYED_FIELD]: deviceId });
      return;
    }
    if (kind === "group") {
      const group = asOtherDeviceBot(payload.group as Wire);
      upsert(deviceId, "groups", { ...held.get(deviceId)?.groups.find((one) => one.id === group.id), ...group });
    }
    if (kind === "bot.deleted") remove(deviceId, "bots", String(payload.botId));
    if (kind === "group.deleted") remove(deviceId, "groups", String(payload.groupId));
    if (typeof payload.threadId === "string") owners.threads.set(payload.threadId, deviceId);
    if (shownHere) broadcast({ ...payload, [RELAYED_FIELD]: deviceId });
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
        if (answer.reset) await reread(deviceId);
        for (const frame of answer.frames) relay(deviceId, frame.payload);
      } catch {
        stream = null;
        wentOffline(deviceId);
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
  }

  const followAll = () => {
    const linked = link.devices().filter((device) => !device.self).map((device) => device.id);
    for (const deviceId of new Set([...held.keys(), ...linked])) {
      if (following.has(deviceId)) continue;
      following.add(deviceId);
      void follow(deviceId);
    }
  };
  setInterval(followAll, RETRY_MS).unref();
  followAll();

  async function handOver(deviceId: string, local: string, name: string): Promise<string> {
    if (dirname(local) !== ATTACHMENTS_DIR || !/^[\w-]+\.\w+$/.test(basename(local)) || !existsSync(local)) return local;
    const bytes = readFileSync(local);
    if (bytes.length > MAX_FORWARD_BYTES) throw Object.assign(new Error(`${name} is too large to send to another device`), { status: 413 });
    const image = imageMimeOf(bytes);
    const mime = image ?? Object.keys(FILE_MIMES).find((one) => FILE_MIMES[one] === extname(local)) ?? "text/plain";
    const uploadId = randomUUID();
    const path = image ? `/api/attachments?uploadId=${uploadId}` : `/api/files?name=${encodeURIComponent(name)}&uploadId=${uploadId}`;
    const answer = await ask(deviceId, "POST", path, { body: bytes, type: mime });
    if (answer.status !== 201) throw Object.assign(new Error(`${name} could not be sent to the other device`), { status: answer.status });
    return (JSON.parse(answer.bytes.toString("utf8")) as { path: string }).path;
  }

  async function withAttachmentsThere(deviceId: string, body: Buffer): Promise<Buffer> {
    const message = JSON.parse(body.toString("utf8")) as { text?: unknown };
    if (typeof message.text !== "string") return body;
    let text = message.text;
    for (const [tag, local, name] of message.text.matchAll(ATTACHED)) text = text.replace(tag, tag.replace(local!, await handOver(deviceId, local!, name!)));
    return text === message.text ? body : Buffer.from(JSON.stringify({ ...message, text }));
  }

  async function forward(deviceId: string, { req, res, url, method }: RouteContext): Promise<void> {
    try {
      const raw = method === "GET" || method === "HEAD" ? undefined : await rawBody(req);
      const body = raw && url.pathname.endsWith("/messages") && String(req.headers["content-type"]).startsWith("application/json") ? await withAttachmentsThere(deviceId, raw) : raw;
      const answer = await ask(deviceId, method, `${url.pathname}${url.search}`, { body, type: req.headers["content-type"] });
      res.writeHead(answer.status, { "content-type": answer.type });
      res.end(answer.bytes);
    } catch (error) {
      const status = Number(Reflect.get(Object(error), "status")) || 502;
      if (status >= 502) wentOffline(deviceId);
      res.writeHead(status === 413 ? 413 : 502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
  }

  async function fromOthers<T>(path: string): Promise<Map<string, T>> {
    const read = await Promise.all([...held.keys()].filter((deviceId) => online.has(deviceId))
      .map(async (deviceId) => [deviceId, await askJson<T>(deviceId, path).catch(() => null)] as const));
    return new Map(read.filter((entry): entry is readonly [string, Awaited<T>] => entry[1] !== null));
  }

  async function mergedChat({ url, res }: RouteContext): Promise<typeof PASS> {
    const answers = await fromOthers<Chat>(`/api/bots${url.search}`);
    onJsonBody(res, (body) => {
      const chat = body as Chat;
      if (!Array.isArray(chat?.bots)) return body;
      const bots = [...held].flatMap(([deviceId, holding]): Wire[] => {
        const answer = answers.get(deviceId);
        if (!answer) return holding.bots.map((bot) => ({ ...shown(bot, deviceId), messages: [], hasMore: false, activeLeafId: null }));
        return (answer.bots ?? []).map((bot) => ({ ...elsewhere(bot), chiefOfStaff: undefined, deviceOffline: false }));
      }).filter((bot) => !here(bot.id) && (bot.movedTo as { state?: string } | undefined)?.state !== "moved");
      const groups = [...held].flatMap(([deviceId, holding]): Wire[] => answers.get(deviceId)?.groups?.map((group) => ({ ...group, deviceOffline: false }))
        ?? holding.groups.map((group) => ({ ...shown(group, deviceId), messages: [], hasMore: false })));
      const fromAnswers = [...answers.values()];
      const runElsewhere = new Set(bots.map((bot) => bot.id));
      return {
        ...chat,
        bots: order.sort([...chat.bots.filter((bot) => !runElsewhere.has(bot.id)), ...bots]),
        groups: [...(chat.groups ?? []), ...groups],
        sections: [...new Set([...(chat.sections ?? []), ...fromAnswers.flatMap((answer) => answer.sections ?? [])])],
        botQueuedMessages: Object.assign({}, chat.botQueuedMessages, ...fromAnswers.map((answer) => answer.botQueuedMessages)),
        computerControl: Object.assign({}, chat.computerControl, ...fromAnswers.map((answer) => answer.computerControl)),
        ...(chat.loadedThreads ? { loadedThreads: [...chat.loadedThreads, ...fromAnswers.flatMap((answer) => answer.loadedThreads ?? [])] } : {}),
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
    const bots = everyBot();
    const unknown = botIds.find((id) => !bots.some((bot) => bot.id === id));
    if (unknown) return json(res, 400, { error: `unknown bot: ${unknown}` });
    const next = reorderStable(bots, botIds as string[]).map((bot) => bot.id);
    order.place(next);
    showOrder(next);
    return json(res, 200, { botIds: next });
  }

  const routes: RouteHandler = async (ctx) => {
    const { req, path, method, auth } = ctx;
    if (!path.startsWith("/api/") || req.headers[OWN_ONLY_HEADER] || !ownerOrAdmin(auth)) return PASS;
    if (path === "/api/bots/order" && method === "PUT") return reorder(ctx);
    const owned = /^\/api\/(bots|groups|threads)\/([^/]+)/.exec(path);
    const id = owned ? decodeURIComponent(owned[2]!) : undefined;
    const runsHere = id !== undefined && here(owned![1] === "threads" ? threadBots.get(id) ?? id : id);
    const deviceId = (owned && !runsHere ? owners[owned[1] as keyof typeof owners].get(id!) : undefined) ?? ctx.url.searchParams.get(ON_DEVICE_PARAM);
    if (deviceId && deviceId !== link.id) return forward(deviceId, ctx);
    const lineDevice = inboxLines.get(/^\/api\/inbox\/([\w-]+)\/(?:read|done)$/.exec(path)?.[1] ?? "");
    if (lineDevice && method === "POST") return markLine(lineDevice, ctx);
    if (method !== "GET") return PASS;
    if (path === "/api/bots") return mergedChat(ctx);
    if (path === "/api/transcripts") return transcripts(ctx);
    if (path === "/api/inbox" || path === "/api/inbox/count") return inbox(ctx);
    if (path === "/api/needs-you" || path === "/api/today") return needsYou(ctx);
    return PASS;
  };
  return { routes, botOrder: order.doc };
}
