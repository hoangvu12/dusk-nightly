import { createHash, randomBytes } from "node:crypto";

import type { Json } from "./drivers/agents-client.ts";

export type McpAnswer = (frame: Json) => Promise<Json | undefined>;

export interface SessionMcp {
  token: string;
  close(): void;
}

/** By the token's digest: a lookup's timing says nothing about a token's characters. */
const served = new Map<string, McpAnswer>();

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export function serveSessionMcp(answer: McpAnswer): SessionMcp {
  const token = randomBytes(32).toString("base64url");
  const key = digest(token);
  served.set(key, answer);
  return { token, close: () => { served.delete(key); } };
}

export function sessionMcpAnswer(token: string): McpAnswer | null {
  return served.get(digest(token)) ?? null;
}

export function serveListOnly(token: string, refusal: string): SessionMcp {
  return serveSessionMcp(async (frame) => {
    if (frame.method === "tools/call") return { jsonrpc: "2.0", id: frame.id, result: { content: [{ type: "text", text: refusal }], isError: true } };
    const answer = sessionMcpAnswer(token);
    if (answer) return answer(frame);
    return frame.id === undefined ? undefined : { jsonrpc: "2.0", id: frame.id, error: { code: -32603, message: "This session has ended." } };
  });
}
