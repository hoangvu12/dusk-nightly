// Modelled on E2B's spec/openapi.yml and spec/envd/envd.yaml (github.com/e2b-dev/E2B).
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, createServer as createNetServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { createWebSocketStream, WebSocketServer } from "ws";

export interface FakeSandbox {
  id: string;
  state: "running" | "paused";
  create: Record<string, unknown>;
  envdAccessToken: string;
  trafficAccessToken: string;
  files: Map<string, { user: string; content: string }>;
}

export interface FakeE2bOptions {
  apiKey: string;
}

export async function startFakeE2b(options: FakeE2bOptions) {
  const sandboxes = new Map<string, FakeSandbox>();
  const requests: Array<{ method: string; path: string }> = [];
  let refuseCreate: { status: number; body: Record<string, unknown> } | null = null;

  const send = (response: ServerResponse, status: number, body?: unknown) => {
    response.writeHead(status, body === undefined ? {} : { "Content-Type": "application/json" });
    response.end(body === undefined ? undefined : JSON.stringify(body));
  };
  const error = (response: ServerResponse, status: number, message: string, errorCode?: string) =>
    send(response, status, { code: status, message, ...(errorCode ? { error_code: errorCode } : {}) });
  const readBody = async (request: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  };
  const view = (sandbox: FakeSandbox) => ({
    templateID: sandbox.create.templateID,
    sandboxID: sandbox.id,
    clientID: "fake",
    envdVersion: "0.4.0",
    envdAccessToken: sandbox.envdAccessToken,
    trafficAccessToken: sandbox.trafficAccessToken,
    domain: null,
  });

  async function envd(request: IncomingMessage, response: ServerResponse, sandbox: FakeSandbox) {
    if (request.headers["x-access-token"] !== sandbox.envdAccessToken) return error(response, 401, "invalid access token");
    const url = new URL(request.url ?? "/", "http://sandbox");
    if (request.method !== "POST" || url.pathname !== "/files") return error(response, 404, "not found");
    const form = await new Response(await readBody(request), { headers: { "content-type": request.headers["content-type"] ?? "" } }).formData();
    const file = form.get("file");
    if (!(file instanceof Blob)) return error(response, 400, "no file");
    const path = url.searchParams.get("path") ?? "";
    sandbox.files.set(path, { user: url.searchParams.get("username") ?? "", content: await file.text() });
    send(response, 200, [{ path, name: path.split("/").pop(), type: "file" }]);
  }

  const PAGE = 2;
  function list(response: ServerResponse, query: URLSearchParams) {
    const wanted = [...new URLSearchParams(query.get("metadata") ?? "")];
    const states = (query.get("state") ?? "running").split(",");
    const matching = [...sandboxes.values()].filter((sandbox) => states.includes(sandbox.state)
      && wanted.every(([key, value]) => (sandbox.create.metadata as Record<string, string> | undefined)?.[key] === value));
    const from = Number(query.get("nextToken") ?? 0);
    const page = matching.slice(from, from + Math.min(PAGE, Number(query.get("limit") ?? PAGE)));
    response.writeHead(200, { "Content-Type": "application/json", ...(from + page.length < matching.length ? { "X-Next-Token": String(from + page.length) } : {}) });
    response.end(JSON.stringify(page.map((sandbox) => ({ sandboxID: sandbox.id, state: sandbox.state, metadata: sandbox.create.metadata }))));
  }

  async function api(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", "http://api");
    const path = url.pathname;
    requests.push({ method: request.method ?? "", path });
    if (request.headers["x-api-key"] !== options.apiKey) return error(response, 401, "Invalid API key");
    const body = await readBody(request);
    const json = body.length ? JSON.parse(body.toString("utf8")) as Record<string, unknown> : {};
    if (request.method === "GET" && path === "/v2/sandboxes") return list(response, url.searchParams);
    if (request.method === "POST" && path === "/sandboxes") {
      if (refuseCreate) return send(response, refuseCreate.status, refuseCreate.body);
      const sandbox: FakeSandbox = {
        id: `i${randomUUID().replace(/-/g, "").slice(0, 19)}`, state: "running", create: json,
        envdAccessToken: randomUUID(), trafficAccessToken: randomUUID(), files: new Map(),
      };
      sandboxes.set(sandbox.id, sandbox);
      return send(response, 201, view(sandbox));
    }
    const match = /^\/sandboxes\/([^/]+)(?:\/(connect|pause))?$/.exec(path);
    const sandbox = match ? sandboxes.get(decodeURIComponent(match[1]!)) : undefined;
    if (!match) return error(response, 404, "not found");
    if (!sandbox) return error(response, 404, `sandbox "${match[1]}" doesn't exist or you don't have access to it`);
    if (request.method === "DELETE" && !match[2]) {
      sandboxes.delete(sandbox.id);
      return send(response, 204);
    }
    if (request.method === "POST" && match[2] === "connect") {
      const resumed = sandbox.state === "paused";
      sandbox.state = "running";
      return send(response, resumed ? 201 : 200, view(sandbox));
    }
    if (request.method === "POST" && match[2] === "pause") {
      if (sandbox.state === "paused") return error(response, 409, "sandbox is already paused");
      sandbox.state = "paused";
      return send(response, 204);
    }
    error(response, 404, "not found");
  }

  const sandboxFor = (request: IncomingMessage) => sandboxes.get(String(request.headers["e2b-sandbox-id"] ?? ""));
  const server = createServer((request, response) => {
    const sandbox = sandboxFor(request);
    const handled = request.headers["e2b-sandbox-id"] === undefined ? api(request, response)
      : sandbox?.state === "running" && request.headers["e2b-sandbox-port"] === "49983" ? envd(request, response, sandbox)
      : Promise.resolve(error(response, 502, "sandbox not running"));
    handled.catch((failure: unknown) => error(response, 500, String(failure)));
  });
  const sshdSockets = new Set<Socket>();
  let sshdConnections = 0;
  const sshd = createNetServer((socket) => {
    sshdConnections++;
    sshdSockets.add(socket);
    socket.on("close", () => sshdSockets.delete(socket)).on("error", () => socket.destroy()).end("SSH-2.0-FakeSandboxSshd\r\n");
  });
  await new Promise<void>((resolve) => sshd.listen(0, "127.0.0.1", resolve));
  const sshdPort = (sshd.address() as AddressInfo).port;
  const connections = new Set<Socket>();
  server.on("connection", (socket) => { connections.add(socket); socket.on("close", () => connections.delete(socket)); });
  const bridge = new WebSocketServer({ noServer: true });
  const toSshd = new Set<Socket>();
  let closed = false;
  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    const sandbox = sandboxFor(request);
    const status = !sandbox || sandbox.state !== "running" || request.headers["e2b-sandbox-port"] !== "8081" ? 502
      : request.headers["e2b-traffic-access-token"] !== sandbox.trafficAccessToken ? 403 : 0;
    if (closed || status) {
      socket.end(`HTTP/1.1 ${status || 502} Refused\r\nConnection: close\r\n\r\n`);
      return;
    }
    bridge.handleUpgrade(request, socket, head, (ws) => {
      if (closed) return ws.terminate();
      const tcp = connect(sshdPort, "127.0.0.1");
      toSshd.add(tcp);
      const stream = createWebSocketStream(ws);
      stream.pipe(tcp).pipe(stream);
      tcp.on("error", () => ws.terminate());
      tcp.on("close", () => toSshd.delete(tcp));
      ws.on("close", () => tcp.destroy());
      stream.on("error", () => tcp.destroy());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    endpoints: { apiUrl: url, sandboxUrl: url },
    sandboxes,
    requests,
    refuseCreates(status: number, body: Record<string, unknown>) { refuseCreate = { status, body }; },
    sshdConnections: () => sshdConnections,
    close: () => new Promise<void>((resolve) => {
      closed = true;
      for (const client of bridge.clients) client.terminate();
      for (const tcp of toSshd) tcp.destroy();
      for (const socket of sshdSockets) socket.destroy();
      bridge.close();
      sshd.close();
      for (const socket of connections) socket.destroy();
      server.close(() => resolve());
    }),
  };
}
