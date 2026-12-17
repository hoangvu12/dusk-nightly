import { harnessMcpTokenEnv } from "../harness-mcp-token.ts";

type MountedEnv = Record<string, string> | Array<{ name: string; value: string }>;
type Mounted = { env: MountedEnv } | { url: string; headers?: Record<string, string> };

export async function askMountedComputer(mounted: Mounted, method: "tools/list" | "tools/call", params: unknown = {}): Promise<{ result?: any; error?: string }> {
  if ("url" in mounted) {
    const response = await fetch(mounted.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...mounted.headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const reply = await response.json() as { result?: any; error?: string | { message?: string } };
    if (!reply.error) return { result: reply.result };
    return { error: typeof reply.error === "string" ? reply.error : reply.error.message ?? JSON.stringify(reply.error) };
  }
  const env = Array.isArray(mounted.env) ? Object.fromEntries(mounted.env.map(({ name, value }) => [name, value])) : mounted.env;
  const response = await fetch(new URL("/api/internal/computer/mcp", env.DUSK_HARNESS_URL), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env[harnessMcpTokenEnv("computer")]}` },
    body: JSON.stringify({ method, params }),
  });
  return await response.json() as { result?: any; error?: string };
}
