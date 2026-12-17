// Security: a request is answered only with a bearer this server minted for that very server: a turn capability of
// the matching kind, or a live session's own token. The capability stays the authority on every call behind it.
import type { IncomingHttpHeaders } from "node:http";

import { agentsMcp } from "../drivers/agents-mcp.ts";
import { AGENTS_MCP_ENV } from "../drivers/agents-mcp-env.ts";
import type { Json } from "../drivers/agents-client.ts";
import { harnessMcpRequest, MAX_INPUT_BYTES, parseHarnessMcpKind, type HarnessMcpKind } from "../harness-mcp-request.ts";
import { sessionMcpAnswer } from "../session-mcp.ts";
import { parseToolLimit, TOOL_LIMIT_HEADER } from "../tool-count-limit.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

import { AGENTS_ENV_HEADER, OWN_MCP_HTTP_PATH, SESSION_MCP_SERVER } from "./own-mcp-http-path.ts";

export type OwnMcpKind = "agents" | HarnessMcpKind;

export type OwnMcpBearer = (token: string, kind: OwnMcpKind) => { botId: string; threadId: string } | null;

function agentsEnv(headers: IncomingHttpHeaders, token: string, harness: string, owner: { botId: string; threadId: string }): NodeJS.ProcessEnv {
  let settings: Record<string, unknown> = {};
  try {
    const raw = headers[AGENTS_ENV_HEADER];
    const parsed = typeof raw === "string" ? JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) settings = parsed as Record<string, unknown>;
  } catch {}
  const env: NodeJS.ProcessEnv = {};
  for (const key of AGENTS_MCP_ENV) if (typeof settings[key] === "string") env[key] = settings[key];
  return { ...env, DUSK_HARNESS_URL: harness, DUSK_COMMS_TOKEN: token, DUSK_BOT_ID: owner.botId, DUSK_THREAD_ID: owner.threadId };
}

const ownKind = (name: string): OwnMcpKind | null => name === "agents" ? name : parseHarnessMcpKind(name);

export function createOwnMcpHttpRoutes(bearer: OwnMcpBearer): RouteHandler {
  return async ({ req, res, path, method, json, readBody }: RouteContext) => {
    if (!path.startsWith(OWN_MCP_HTTP_PATH)) return PASS;
    const name = path.slice(OWN_MCP_HTTP_PATH.length);
    const kind = ownKind(name);
    if (!kind && name !== SESSION_MCP_SERVER) return json(res, 404, { error: "no such MCP server" });
    // No server-sent stream and no session to end: a client falls back to plain request and response.
    if (method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return;
    }
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
    const owner = token && kind ? bearer(token, kind) : null;
    const session = token && !kind ? sessionMcpAnswer(token) : null;
    if (!token || (!owner && !session)) return json(res, 401, { error: "unauthorized" });
    const body = await readBody(req, MAX_INPUT_BYTES);
    const harness = `http://127.0.0.1:${req.socket.localPort}`;
    const answer: (frame: Json) => Promise<unknown> = session
      ?? (kind === "agents" ? agentsMcp(agentsEnv(req.headers, token, harness, owner!))
        : (frame) => harnessMcpRequest(frame, { url: `${harness}/`, token, kind: kind!, toolLimit: parseToolLimit(req.headers[TOOL_LIMIT_HEADER]) }));
    const frames: Json[] = Array.isArray(body) ? body : [body];
    const replies = (await Promise.all(frames.map(async (frame) => {
      const reply = await answer(frame) as { result?: { protocolVersion?: unknown } } | undefined;
      const asked = (frame?.params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      if (frame?.method === "initialize" && typeof asked === "string" && reply?.result) reply.result.protocolVersion = asked;
      return reply;
    }))).filter((reply) => reply !== undefined);
    if (!replies.length) {
      res.writeHead(202);
      res.end();
      return;
    }
    json(res, 200, Array.isArray(body) ? replies : replies[0]);
  };
}
