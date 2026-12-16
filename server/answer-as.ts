import { randomBytes } from "node:crypto";
import { request, type IncomingMessage } from "node:http";

import type { RequestAuth } from "./request-auth.ts";

const ACTING_HEADER = "x-dusk-acting";

export interface RouteAnswer { status: number; body: unknown }
export interface RouteCall { method: string; path: string; body?: { bytes: Buffer; type: string } }

export const OWNER: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };

export function createAnswerAs(port: number) {
  const tickets = new Map<string, RequestAuth>();
  return {
    redeemTicket(req: IncomingMessage): RequestAuth | undefined {
      const ticket = req.headers[ACTING_HEADER];
      if (typeof ticket !== "string") return undefined;
      const auth = tickets.get(ticket);
      tickets.delete(ticket);
      return auth;
    },
    answer(auth: RequestAuth, call: RouteCall): Promise<RouteAnswer> {
      const ticket = randomBytes(32).toString("base64url");
      tickets.set(ticket, auth);
      const headers = { host: `127.0.0.1:${port}`, [ACTING_HEADER]: ticket, ...(call.body ? { "content-type": call.body.type } : {}) };
      return new Promise<RouteAnswer>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path: call.path, method: call.method, headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("error", reject);
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let body: unknown = text;
            try { body = text ? JSON.parse(text) : null; } catch {}
            resolve({ status: res.statusCode ?? 502, body });
          });
        });
        req.on("error", reject);
        req.end(call.body?.bytes);
      }).finally(() => tickets.delete(ticket));
    },
  };
}
