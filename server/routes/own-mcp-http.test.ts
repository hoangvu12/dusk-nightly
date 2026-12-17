import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { serveListOnly, serveSessionMcp } from "../session-mcp.ts";
import { createOwnMcpHttpRoutes, type OwnMcpKind } from "./own-mcp-http.ts";
import { AGENTS_ENV_HEADER, OWN_MCP_HTTP_PATH, SESSION_MCP_SERVER } from "./own-mcp-http-path.ts";
import { TOOL_LIMIT_ENV, TOOL_LIMIT_HEADER } from "../tool-count-limit.ts";

const MINTED: Record<string, { kind: OwnMcpKind; botId: string; threadId: string }> = {
  "turn-capability": { kind: "browser", botId: "chief", threadId: "t1" },
  "agents-capability": { kind: "agents", botId: "chief", threadId: "t1" },
  "worker-capability": { kind: "agents", botId: "w2", threadId: "t2" },
};
const routes = createOwnMcpHttpRoutes((token, kind) => {
  const minted = MINTED[token];
  return minted?.kind === kind ? { botId: minted.botId, threadId: minted.threadId } : null;
});

/** This server's own internal endpoints, as the stdio proxies reach them: the turn's capability is checked there. */
const internalCalls: Array<{ path: string; authorization?: string; body?: unknown }> = [];
let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname.startsWith(OWN_MCP_HTTP_PATH)) {
      await routes({ req, res, url, path: url.pathname, method: req.method ?? "GET", auth: {} as RequestAuth, json, readBody });
      return;
    }
    const body = req.method === "POST" ? await readBody(req) : undefined;
    internalCalls.push({ path: `${url.pathname}${url.search}`, authorization: req.headers.authorization, body });
    if (!MINTED[(req.headers.authorization ?? "").replace(/^Bearer /, "")]) return json(res, 401, { error: "unauthorized" });
    if (url.pathname === "/api/internal/browser/mcp") {
      const call = body as { method: string; params?: { name?: string } };
      return json(res, 200, { result: call.method === "tools/list"
        ? { tools: [{ name: "agent_browser_open", inputSchema: { type: "object" } }] }
        : { content: [{ type: "text", text: `ran ${call.params?.name}` }] } });
    }
    if (url.pathname === "/api/internal/agents") return json(res, 200, { bots: [{ id: "w1", name: "W1", model: "m" }] });
    return json(res, 404, { error: "no such endpoint" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const post = (kind: string, body: unknown, headers: Record<string, string> = { authorization: "Bearer turn-capability" }) =>
  fetch(`${base}${OWN_MCP_HTTP_PATH}${kind}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) });
const agentsHeaders = (settings: Record<string, string>, token = "agents-capability") => ({ authorization: `Bearer ${token}`,
  [AGENTS_ENV_HEADER]: Buffer.from(JSON.stringify(settings)).toString("base64url") });
const toolNames = async (response: Response) => ((await response.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((tool) => tool.name);

describe("dusk bot's own MCP servers over HTTP", () => {
  it("answers a browser session the way its stdio proxy does, with the turn's capability on every call", async () => {
    const init = await post("browser", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } });
    expect(init.status).toBe(200);
    expect(await init.json()).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18", serverInfo: { name: "duskbot-browser" } } });
    const notice = await post("browser", { jsonrpc: "2.0", method: "notifications/initialized" });
    expect([notice.status, await notice.text()]).toEqual([202, ""]);
    expect(await (await post("browser", { jsonrpc: "2.0", id: 2, method: "tools/list" })).json())
      .toEqual({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "agent_browser_open", inputSchema: { type: "object" } }] } });
    const batch = await (await post("browser", [{ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "agent_browser_open", arguments: {} } },
      { jsonrpc: "2.0", id: 4, method: "ping" }])).json();
    expect(batch).toEqual([{ jsonrpc: "2.0", id: 3, result: { content: [{ type: "text", text: "ran agent_browser_open" }] } }, { jsonrpc: "2.0", id: 4, result: {} }]);
    expect(internalCalls.filter((call) => call.path === "/api/internal/browser/mcp").every((call) => call.authorization === "Bearer turn-capability")).toBe(true);
  });

  it("refuses a missing, unknown or other server's bearer before anything is answered, and offers no stream or unknown server", async () => {
    internalCalls.length = 0;
    expect((await post("browser", { jsonrpc: "2.0", id: 1, method: "tools/list" }, {})).status).toBe(401);
    expect((await post("browser", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: "Bearer stolen" })).status).toBe(401);
    expect((await post("agents", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: "Bearer turn-capability" })).status).toBe(401);
    expect((await post("data", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: "Bearer agents-capability" })).status).toBe(401);
    expect((await post(SESSION_MCP_SERVER, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: "Bearer agents-capability" })).status).toBe(401);
    expect(internalCalls).toEqual([]);
    expect((await fetch(`${base}${OWN_MCP_HTTP_PATH}browser`, { headers: { authorization: "Bearer turn-capability" } })).status).toBe(405);
    expect((await post("shell", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(404);
  });

  it("serves the agents server with the bot's own settings, and calls the harness as the bot its bearer was minted for", async () => {
    const worker = await toolNames(await post("agents", { jsonrpc: "2.0", id: 1, method: "tools/list" }, agentsHeaders({}, "worker-capability")));
    const chief = await toolNames(await post("agents", { jsonrpc: "2.0", id: 1, method: "tools/list" }, agentsHeaders({ DUSK_CHIEF_OF_STAFF: "1" })));
    expect(worker).toContain("coordinate_bots");
    expect(chief.length).toBeGreaterThan(worker.length);
    internalCalls.length = 0;
    const call = await (await post("agents", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_bots", arguments: {} } },
      agentsHeaders({ DUSK_BOT_ID: "w2", DUSK_THREAD_ID: "t2", DUSK_HARNESS_URL: "http://203.0.113.9:1" }))).json();
    expect(call).toMatchObject({ id: 2, result: { content: [{ type: "text", text: expect.stringContaining("W1") }] } });
    expect(internalCalls).toEqual([
      expect.objectContaining({ path: "/api/internal/agents?self=chief", authorization: "Bearer agents-capability" }),
      expect.objectContaining({ path: "/api/internal/tool-timing", authorization: "Bearer agents-capability", body: expect.objectContaining({ name: "list_bots", ok: true }) }),
    ]);
  });

  it("lists no more of a server's tools than the turn's tool limit allows", async () => {
    const limited = await (await post("browser", { jsonrpc: "2.0", id: 5, method: "tools/list" },
      { authorization: "Bearer turn-capability", [TOOL_LIMIT_HEADER]: "0" })).json();
    expect(limited).toEqual({ jsonrpc: "2.0", id: 5, result: { tools: [] } });
    const whole = await toolNames(await post("agents", { jsonrpc: "2.0", id: 6, method: "tools/list" }, agentsHeaders({})));
    expect(await toolNames(await post("agents", { jsonrpc: "2.0", id: 6, method: "tools/list" }, agentsHeaders({ [TOOL_LIMIT_ENV]: "3" })))).toEqual(whole.slice(0, 3));
  });

  it("answers a session's own server under its token only, only while the session holds it", async () => {
    const tool = { name: "ask_user", inputSchema: { type: "object" } };
    const first = serveSessionMcp(async (frame) => ({ jsonrpc: "2.0", id: frame.id, result: frame.method === "tools/list" ? { tools: [tool] } : { content: [{ type: "text", text: "first" }] } }));
    const second = serveSessionMcp(async (frame) => ({ jsonrpc: "2.0", id: frame.id, result: { content: [{ type: "text", text: "second" }] } }));
    const call = (token: string) => post(SESSION_MCP_SERVER, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_user", arguments: {} } }, { authorization: `Bearer ${token}` });
    expect(await toolNames(await post(SESSION_MCP_SERVER, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: `Bearer ${first.token}` }))).toEqual(["ask_user"]);
    expect(await (await call(first.token)).json()).toMatchObject({ result: { content: [{ text: "first" }] } });
    expect(await (await call(second.token)).json()).toMatchObject({ result: { content: [{ text: "second" }] } });
    const copy = serveListOnly(first.token, "no tools here");
    expect(await toolNames(await post(SESSION_MCP_SERVER, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: `Bearer ${copy.token}` }))).toEqual(["ask_user"]);
    expect(await (await call(copy.token)).json()).toMatchObject({ result: { isError: true, content: [{ text: "no tools here" }] } });
    first.close();
    copy.close();
    expect((await call(first.token)).status).toBe(401);
    expect((await call(copy.token)).status).toBe(401);
    expect((await call(second.token)).status).toBe(200);
    second.close();
  });
});
