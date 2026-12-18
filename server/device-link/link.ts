import { request, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { pipeline, type Readable } from "node:stream";
import { hostname } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import type { DeviceSettings, DevicesView, WireDevice } from "../../shared/device-link.ts";
import { readSavedStateOrEmpty, writeFileAtomicIfChanged } from "../atomic.ts";
import { json, readBody } from "../harness/http.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import { DeviceLinkError, deviceIdentity, deviceSettings, linkRoute, type LinkCaller, type LinkRoute } from "./route.ts";
import { readTailnet, tailnetUserOf, tailscaleCli, type Tailnet, type TailnetNode } from "./tailnet.ts";
import { tailnetListener } from "./tailnet-listener.ts";

const DEFAULT_LINK_PORT = 8797;
const REFRESH_MS = 3_000;
const PROBE_MS = 2_000;
export const OFFLINE_WITHIN_MS = REFRESH_MS + PROBE_MS;
const OWNER_CHECK_MS = 60_000;
const SEEN_SAVE_MS = 60_000;
const CALLER_HEADER = "x-dusk-device";

const identity = linkRoute("identity", z.object({}), deviceIdentity);
const settings = linkRoute("device-settings", deviceSettings, deviceIdentity);

const savedSchema = z.object({
  self: z.object({ name: z.string().optional(), alwaysOn: z.boolean().optional() }).default({}),
  peers: z.record(z.string(), z.object({ name: z.string(), alwaysOn: z.boolean(), address: z.string(), platform: z.string().optional(), lastSeenAt: z.string().optional() })).default({}),
});

type Handler = (input: unknown, caller: LinkCaller) => Promise<unknown>;
export type RawHandler = (req: IncomingMessage, res: ServerResponse, caller: LinkCaller) => void;
const STREAM_IDLE_MS = 30_000;

export interface DeviceLink {
  readonly id: string;
  readonly name: string;
  devices(): WireDevice[];
  call<In extends z.ZodType, Out extends z.ZodType>(deviceId: string, route: LinkRoute<In, Out>, input: z.input<In>, options?: { timeoutMs?: number }): Promise<z.output<Out>>;
  handle<In extends z.ZodType, Out extends z.ZodType>(route: LinkRoute<In, Out>, handler: (input: z.output<In>, caller: LinkCaller) => Promise<z.input<Out>>): void;
  rawRequest(deviceId: string, name: string, request: { headers: OutgoingHttpHeaders; body?: Readable }): Promise<IncomingMessage>;
  handleRawRequest(name: string, handler: RawHandler): void;
  routes: RouteHandler;
}

export const onlineNow = (devices: readonly WireDevice[]) =>
  `Online now: ${devices.filter((one) => one.online).map((one) => one.self ? `${one.name} (this device)` : one.name).join(", ")}.`;

export function onlineDevice(link: Pick<DeviceLink, "devices">, wanted: string) {
  const devices = link.devices();
  const key = wanted.trim();
  const device = devices.find((one) => one.id === key) ?? devices.find((one) => one.name.trim().toLowerCase() === key.toLowerCase());
  const online = onlineNow(devices);
  if (!device) return new DeviceLinkError(404, `No device is named "${key}". ${online}`);
  if (!device.online) return new DeviceLinkError(503, `${whyNotOnline(device)} ${online}`);
  return device;
}

function ago(seconds: number): string {
  if (seconds < 60) return "just now";
  if (seconds < 3_600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)} h ago`;
  return seconds < 172_800 ? "1 day ago" : `${Math.floor(seconds / 86_400)} days ago`;
}

export function lastSeen(lastSeenAt: string, now = Date.now()): string {
  return `last seen ${lastSeenAt}, ${ago(Math.max(0, Math.floor((now - Date.parse(lastSeenAt)) / 1_000)))}`;
}

export function whyNotOnline(device: Pick<WireDevice, "name" | "unreachablePort" | "lastSeenAt">): string {
  return device.unreachablePort === undefined ? `${device.name} is offline${device.lastSeenAt ? ` (${lastSeen(device.lastSeenAt)})` : ""}.`
    : `${device.name} is on, but dusk there can't be reached on port ${device.unreachablePort}; its firewall may be blocking it.`;
}

function linkPort(): number {
  const port = Number(process.env.DUSK_LINK_PORT);
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : DEFAULT_LINK_PORT;
}

const loadSaved = (file: string): z.infer<typeof savedSchema> => readSavedStateOrEmpty(file, savedSchema, savedSchema.parse({}));

function errorText(body: unknown): string | null {
  const error = body && typeof body === "object" ? Reflect.get(body, "error") : undefined;
  return typeof error === "string" ? error : null;
}

export function startDeviceLink(deps: { dataDir: string; id: string; headless: boolean; onTailnetAddress: (address: string) => void }): DeviceLink {
  const { id } = deps;
  const cli = tailscaleCli(deps.dataDir);
  const port = linkPort();
  const file = join(deps.dataDir, "devices.json");
  const saved = loadSaved(file);
  const handlers = new Map<string, { input: z.ZodType; handler: Handler }>();
  const rawHandlers = new Map<string, RawHandler>();
  const ownerUntil = new Map<string, number>();
  let tailnet: Tailnet | null = null;
  let online = new Set<string>();
  let unreachable = new Set<string>();
  const seenAt = new Map<string, string>();
  const seenNow = (peerId: string) => seenAt.set(peerId, new Date().toISOString().replace(/\.\d+Z$/, "Z"));

  const listener = tailnetListener("device link", port, (req, res) => void serve(req, res));
  const save = () => writeFileAtomicIfChanged(file, `${JSON.stringify(saved, null, 2)}\n`);
  const selfIdentity = () => ({ id, name: saved.self.name ?? tailnet?.self.hostName ?? hostname(), alwaysOn: saved.self.alwaysOn ?? deps.headless, platform: process.platform });
  const applySelf = (change: DeviceSettings) => {
    Object.assign(saved.self, change);
    save();
    return selfIdentity();
  };

  const devices = (): WireDevice[] => [
    { ...selfIdentity(), online: true, self: true },
    ...Object.entries(saved.peers)
      .map(([peerId, peer]) => ({
        id: peerId, name: peer.name, alwaysOn: peer.alwaysOn, ...(peer.platform ? { platform: peer.platform } : {}), online: online.has(peerId),
        lastSeenAt: seenAt.get(peerId) ?? peer.lastSeenAt,
        ...(unreachable.has(peerId) ? { unreachablePort: port } : {}), self: false,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];

  async function isOwner(address: string): Promise<boolean> {
    if ((ownerUntil.get(address) ?? 0) > Date.now()) return true;
    if (!cli || !tailnet) return false;
    if (await tailnetUserOf(cli, address) !== tailnet.self.userId) return false;
    ownerUntil.set(address, Date.now() + OWNER_CHECK_MS);
    return true;
  }

  async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const address = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    if (!await isOwner(address)) return json(res, 403, { error: "Only the owner's own devices may call this device." });
    const name = /^\/link\/([\w-]+)$/.exec(new URL(req.url ?? "/", "http://link").pathname)?.[1];
    const entry = name && req.method === "POST" ? handlers.get(name) ?? rawHandlers.get(name) : undefined;
    if (!entry) return json(res, 404, { error: "No such device link route." });
    const caller = req.headers[CALLER_HEADER];
    if (typeof caller !== "string" || !caller) return json(res, 400, { error: `Send the calling device's id in ${CALLER_HEADER}.` });
    if (typeof entry === "function") return entry(req, res, { id: caller, address });
    try {
      const input = entry.input.safeParse(await readBody(req));
      if (!input.success) return json(res, 400, { error: z.prettifyError(input.error) });
      json(res, 200, await entry.handler(input.data, { id: caller, address }));
    } catch (error) {
      const status = error instanceof DeviceLinkError ? error.status : Number(Reflect.get(Object(error), "status")) || 500;
      json(res, status, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  function send(address: string, name: string, input: unknown, timeoutMs: number): Promise<{ status: number; body: unknown }> {
    const data = JSON.stringify(input);
    return new Promise((resolve, reject) => {
      const req = request({
        host: address, port, path: `/link/${name}`, method: "POST", localAddress: tailnet?.self.address, signal: AbortSignal.timeout(timeoutMs),
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data), [CALLER_HEADER]: id },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          let body: unknown = null;
          try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { body = null; }
          resolve({ status: res.statusCode ?? 0, body });
        });
      });
      req.on("error", reject);
      req.end(data);
    });
  }

  function reach(deviceId: string): { address: string; name: string } {
    const peer = saved.peers[deviceId];
    if (deviceId !== id && !peer) throw new DeviceLinkError(404, "No such device.");
    const address = deviceId === id ? tailnet?.self.address : peer?.address;
    if (!tailnet || !address) throw new DeviceLinkError(503, "Tailscale is not running on this device.");
    return { address, name: peer?.name ?? selfIdentity().name };
  }

  async function rawRequest(deviceId: string, route: string, out: { headers: OutgoingHttpHeaders; body?: Readable }): Promise<IncomingMessage> {
    const { address, name } = reach(deviceId);
    return new Promise((resolve, reject) => {
      const req = request({ host: address, port, path: `/link/${route}`, method: "POST", localAddress: tailnet?.self.address, headers: { ...out.headers, [CALLER_HEADER]: id } }, resolve);
      req.setTimeout(STREAM_IDLE_MS, () => req.destroy());
      req.on("error", () => reject(new DeviceLinkError(504, `${name} did not answer.`)));
      if (out.body) pipeline(out.body, req, () => {});
      else req.end();
    });
  }

  async function call<In extends z.ZodType, Out extends z.ZodType>(deviceId: string, route: LinkRoute<In, Out>, input: z.input<In>, options: { timeoutMs?: number } = {}): Promise<z.output<Out>> {
    const { address, name } = reach(deviceId);
    let answer: { status: number; body: unknown };
    try {
      answer = await send(address, route.name, input, options.timeoutMs ?? 30_000);
    } catch {
      const device = devices().find((one) => one.id === deviceId);
      throw new DeviceLinkError(504, device && !device.online ? whyNotOnline(device) : `${name} did not answer.`);
    }
    if (answer.status !== 200) throw new DeviceLinkError(answer.status, errorText(answer.body) ?? `${name} answered ${answer.status}.`);
    const output = route.output.safeParse(answer.body);
    if (!output.success) throw new DeviceLinkError(502, `${name} answered ${route.name} with something else: ${z.prettifyError(output.error)}`);
    return output.data;
  }

  async function probe(peer: TailnetNode): Promise<{ answered: string } | { unreachable: string[] } | null> {
    let answer: { status: number; body: unknown };
    try {
      answer = await send(peer.address, identity.name, {}, PROBE_MS);
    } catch {
      return { unreachable: Object.keys(saved.peers).filter((peerId) => saved.peers[peerId]!.address === peer.address) };
    }
    const them = deviceIdentity.safeParse(answer.body);
    if (answer.status !== 200 || !them.success || them.data.id === id) return null;
    const { name, alwaysOn, platform } = them.data;
    const { lastSeenAt } = saved.peers[them.data.id] ?? {};
    saved.peers[them.data.id] = { name, alwaysOn, address: peer.address, ...(platform ? { platform } : {}), ...(lastSeenAt ? { lastSeenAt } : {}) };
    seenNow(them.data.id);
    return { answered: them.data.id };
  }

  async function refresh(): Promise<void> {
    const next = cli ? await readTailnet(cli) : null;
    tailnet = next;
    if (!next) {
      online = new Set();
      unreachable = new Set();
      return;
    }
    listener.follow(next.self.address);
    deps.onTailnetAddress(next.self.address);
    const mine = next.peers.filter((peer) => peer.userId === next.self.userId && peer.online);
    const probed = await Promise.all(mine.map(probe));
    online = new Set(probed.flatMap((one) => (one && "answered" in one ? [one.answered] : [])));
    unreachable = new Set(probed.flatMap((one) => (one && "unreachable" in one ? one.unreachable : [])));
    for (const [peerId, at] of seenAt) {
      const peer = saved.peers[peerId];
      if (peer && (!online.has(peerId) || !peer.lastSeenAt || Date.parse(at) - Date.parse(peer.lastSeenAt) >= SEEN_SAVE_MS)) peer.lastSeenAt = at;
    }
    save();
  }

  const loop = async () => {
    await refresh().catch((error: unknown) => console.warn(`device link: refresh failed: ${(error as Error).message}`));
    setTimeout(() => void loop(), REFRESH_MS).unref();
  };

  const link: DeviceLink = {
    id,
    get name() { return selfIdentity().name; },
    devices,
    call,
    handle(route, handler) {
      handlers.set(route.name, { input: route.input, handler: handler as Handler });
    },
    rawRequest,
    handleRawRequest(name, handler) {
      rawHandlers.set(name, handler);
    },
    routes: async ({ req, res, path, method, json, readBody }) => {
      if (path === "/api/devices" && method === "GET") return json(res, 200, { tailnet: tailnet !== null, devices: devices() } satisfies DevicesView);
      const deviceId = /^\/api\/devices\/([\w-]+)$/.exec(path)?.[1];
      if (!deviceId || method !== "PATCH") return PASS;
      const change = deviceSettings.safeParse(await readBody(req, 4_096));
      if (!change.success) return json(res, 400, { error: z.prettifyError(change.error) });
      if (deviceId === id) applySelf(change.data);
      else {
        try {
          const them = await call(deviceId, settings, change.data);
          saved.peers[deviceId] = { ...saved.peers[deviceId]!, name: them.name, alwaysOn: them.alwaysOn };
          online.add(deviceId);
          seenNow(deviceId);
          unreachable.delete(deviceId);
          save();
        } catch (error) {
          if (!(error instanceof DeviceLinkError)) throw error;
          return json(res, error.status === 404 ? 404 : 502, { error: error.message });
        }
      }
      return json(res, 200, devices().find((device) => device.id === deviceId));
    },
  };
  link.handle(identity, async () => selfIdentity());
  link.handle(settings, async (change) => applySelf(change));
  void loop();
  return link;
}
