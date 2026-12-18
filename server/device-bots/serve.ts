import { request, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream";
import { z } from "zod";

import type { DeviceLink, RawHandler } from "../device-link/link.ts";
import { linkRoute } from "../device-link/route.ts";

export const OWN_ONLY_HEADER = "x-dusk-own-only";
export const THREAD_ROUTED_HEADER = "x-dusk-thread-routed";
export const RELAYED_FIELD = "relayedFrom";

export const appRequest = linkRoute("app-request",
  z.object({ method: z.string().regex(/^[A-Z]+$/), path: z.string().regex(/^\/api\//), type: z.string().optional(), body: z.string().optional() }),
  z.object({ status: z.number().int(), type: z.string(), body: z.string() }));

const frame = z.object({ n: z.number().int(), payload: z.record(z.string(), z.unknown()) });
export const appEvents = linkRoute("app-events",
  z.object({ stream: z.string().nullable(), after: z.number().int(), waitMs: z.number().int().min(0).max(20_000) }),
  z.object({ stream: z.string(), reset: z.boolean(), last: z.number().int(), frames: z.array(frame) }));

export const APP_STREAM = "app-stream";
const METHOD_HEADER = "x-dusk-method";
const PATH_HEADER = "x-dusk-path";
const PASSED_ON = ["content-length", "range", "if-none-match"] as const;
const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding"]);

const KEPT_FRAMES = 2_000;
const IDLE_CLOSE_MS = 60_000;

export interface Loopback {
  port: number;
  ownerToken: () => string | undefined;
}

function headersFor(own: Loopback, type?: string, threadRouted = false): Record<string, string> {
  const token = own.ownerToken();
  return { host: `127.0.0.1:${own.port}`, [OWN_ONLY_HEADER]: "1", ...(threadRouted ? { [THREAD_ROUTED_HEADER]: "1" } : {}), ...(type ? { "content-type": type } : {}), ...(token ? { "x-dusk-desktop-owner": token } : {}) };
}

function passedOn(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  return Object.fromEntries(PASSED_ON.flatMap((name) => headers[name] === undefined ? [] : [[name, headers[name]]]));
}

export function appStreamRequest(method: string, path: string, from: IncomingHttpHeaders): OutgoingHttpHeaders {
  return { [METHOD_HEADER]: method, [PATH_HEADER]: path, ...(from["content-type"] ? { "content-type": from["content-type"] } : {}), ...passedOn(from) };
}

export function relayAnswer(answer: IncomingMessage, res: ServerResponse): void {
  if (res.destroyed) return void answer.destroy();
  res.writeHead(answer.statusCode ?? 502, Object.fromEntries(Object.entries(answer.headers).filter(([name]) => !HOP_BY_HOP.has(name))));
  pipeline(answer, res, () => {});
}

function ownStream(own: Loopback): RawHandler {
  return (req, res) => {
    const method = String(req.headers[METHOD_HEADER]);
    const path = String(req.headers[PATH_HEADER]);
    if (!/^[A-Z]+$/.test(method) || !path.startsWith("/api/")) {
      req.resume();
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "Send the method and an /api/ path." }));
    }
    const type = req.headers["content-type"];
    const out = request({ host: "127.0.0.1", port: own.port, path, method, headers: { ...headersFor(own, type), ...passedOn(req.headers) } }, (answer) => relayAnswer(answer, res));
    out.on("error", () => {
      if (res.headersSent) return res.destroy();
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "This device's app did not answer." }));
    });
    pipeline(req, out, () => {});
  };
}

export function ownRequest(own: Loopback, input: z.output<typeof appRequest.input>, threadRouted = false): Promise<z.input<typeof appRequest.output>> {
  const body = input.body === undefined ? undefined : Buffer.from(input.body, "base64");
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: own.port, path: input.path, method: input.method, headers: headersFor(own, input.type, threadRouted) }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode ?? 502, type: String(res.headers["content-type"] ?? "application/json"), body: Buffer.concat(chunks).toString("base64") }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

function ownFrames(own: Loopback) {
  const stream = randomUUID();
  const frames: z.output<typeof frame>[] = [];
  const waiting = new Set<() => void>();
  let next = 0;
  let lastPoll = 0;
  let open: ReturnType<typeof request> | null = null;

  const add = (payload: Record<string, unknown>) => {
    if (payload.kind === "hello" || payload.kind === "ping" || payload[RELAYED_FIELD]) return;
    frames.push({ n: ++next, payload });
    if (frames.length > KEPT_FRAMES) frames.shift();
    for (const wake of waiting) wake();
  };

  const connect = () => {
    let buffered = "";
    const req = request({ host: "127.0.0.1", port: own.port, path: "/api/events?screens=off", headers: headersFor(own) }, (res) => {
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffered += chunk;
        let end: number;
        while ((end = buffered.indexOf("\n\n")) >= 0) {
          const data = buffered.slice(0, end).split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("\n");
          buffered = buffered.slice(end + 2);
          try { if (data) add(JSON.parse(data) as Record<string, unknown>); } catch {}
        }
      });
      res.on("close", () => { if (open === req) open = null; });
    });
    req.on("error", () => { if (open === req) open = null; });
    req.end();
    open = req;
  };

  setInterval(() => {
    if (open && Date.now() - lastPoll > IDLE_CLOSE_MS) {
      open.destroy();
      open = null;
    }
  }, IDLE_CLOSE_MS).unref();

  return async ({ stream: theirs, after, waitMs }: z.output<typeof appEvents.input>): Promise<z.input<typeof appEvents.output>> => {
    lastPoll = Date.now();
    const reset = theirs !== stream || !open || (frames.length > 0 && frames[0]!.n > after + 1);
    if (!open) connect();
    if (reset) return { stream, reset: true, last: next, frames: [] };
    if (next <= after) {
      await new Promise<void>((resolve) => {
        const wake = () => { waiting.delete(wake); clearTimeout(timer); resolve(); };
        const timer = setTimeout(wake, waitMs);
        waiting.add(wake);
      });
    }
    return { stream, reset: false, last: next, frames: frames.filter((entry) => entry.n > after) };
  };
}

export function serveOwnApp(link: DeviceLink, own: Loopback): void {
  link.handle(appRequest, (input) => ownRequest(own, input));
  link.handle(appEvents, ownFrames(own));
  link.handleRawRequest(APP_STREAM, ownStream(own));
}
