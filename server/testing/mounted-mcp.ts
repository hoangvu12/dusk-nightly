import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

import { AGENTS_ENV_HEADER } from "../routes/own-mcp-http-path.ts";
import { waitForExit } from "./cleanup.ts";

export type McpMount = { command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string> };

export function agentsEnv(mount: McpMount | null | undefined): Record<string, string> {
  if (!mount?.url) return mount?.env ?? {};
  const raw = mount.headers?.[AGENTS_ENV_HEADER];
  const settings = raw ? JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Record<string, string> : {};
  const token = /^Bearer (\S+)$/.exec(mount.headers?.authorization ?? "")?.[1];
  return { ...settings, DUSK_HARNESS_URL: new URL(mount.url).origin, ...(token ? { DUSK_COMMS_TOKEN: token } : {}) };
}

export interface McpReply {
  jsonrpc: "2.0";
  id?: number;
  result?: { content?: Array<{ type?: string; text?: string }>; isError?: boolean; tools?: unknown[]; [field: string]: unknown };
  error?: { code: number; message: string };
}

export interface McpConnection {
  request(method: string, params?: unknown): Promise<McpReply>;
  close(): Promise<void>;
}

export function connectMcp(mount: McpMount, env: NodeJS.ProcessEnv = process.env): McpConnection {
  let next = 0;
  if (mount.url) {
    const url = mount.url;
    return {
      async request(method, params = {}) {
        const response = await fetch(url, { method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...mount.headers },
          body: JSON.stringify({ jsonrpc: "2.0", id: ++next, method, params }) });
        if (!response.ok) return { jsonrpc: "2.0", error: { code: response.status, message: `HTTP ${response.status}: ${await response.text()}` } };
        return await response.json() as McpReply;
      },
      async close() {},
    };
  }
  const child = spawn(mount.command!, mount.args ?? [], { env: { ...env, ...mount.env }, stdio: ["pipe", "pipe", "pipe"] });
  child.stderr.resume();
  const pending = new Map<number, { resolve: (reply: McpReply) => void; reject: (error: Error) => void }>();
  const failAll = (error: Error) => { for (const waiter of pending.values()) waiter.reject(error); pending.clear(); };
  createInterface({ input: child.stdout }).on("line", (line) => {
    let reply: McpReply;
    try { reply = JSON.parse(line) as McpReply; } catch { return failAll(new Error(`MCP server wrote a line that is not JSON: ${line.slice(0, 200)}`)); }
    pending.get(reply.id!)?.resolve(reply);
    pending.delete(reply.id!);
  });
  child.on("error", failAll);
  child.on("exit", (code, signal) => failAll(new Error(`MCP server exited before answering: ${signal ?? code}`)));
  child.stdin.on("error", failAll);
  return {
    request: (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    }),
    async close() {
      child.stdin.destroy();
      await waitForExit(child, { signal: "SIGTERM", graceMs: 500 });
    },
  };
}
