// The subset of E2B's REST API (https://api.e2b.app, spec/openapi.yml in e2b-dev/E2B) and envd's file upload that the sandbox provider uses.

export const E2B_API_URL = "https://api.e2b.app";
export const E2B_DOMAIN = "e2b.app";
export const ENVD_PORT = 49983;

export interface E2bEndpoints {
  apiUrl: string;
  /** E2B's shared sandbox host: a request names its sandbox and port in the E2b-Sandbox-Id and E2b-Sandbox-Port headers instead of the hostname. */
  sandboxUrl?: string;
}

export interface E2bSandbox {
  sandboxID: string;
  envdAccessToken?: string;
  trafficAccessToken?: string | null;
  domain?: string | null;
}

export interface E2bCreate {
  templateID: string;
  timeout: number;
  autoPause: boolean;
  network: { allowPublicTraffic: boolean };
  metadata: Record<string, string>;
}

export class E2bApiError extends Error {
  readonly status: number;
  readonly errorCode: string | undefined;
  constructor(status: number, message: string, errorCode?: string) {
    super(message);
    this.status = status;
    this.errorCode = errorCode;
  }
}

export interface SandboxAddress {
  url: string;
  headers: Record<string, string>;
}

export function sandboxAddress(endpoints: E2bEndpoints, sandbox: E2bSandbox, port: number, scheme: "https" | "wss"): SandboxAddress {
  const token: Record<string, string> = sandbox.trafficAccessToken ? { "e2b-traffic-access-token": sandbox.trafficAccessToken } : {};
  if (endpoints.sandboxUrl) {
    const url = new URL(endpoints.sandboxUrl);
    url.protocol = scheme === "wss" ? url.protocol.replace(/^http/, "ws") : url.protocol;
    return { url: url.toString(), headers: { "E2b-Sandbox-Id": sandbox.sandboxID, "E2b-Sandbox-Port": String(port), ...token } };
  }
  return { url: `${scheme}://${port}-${sandbox.sandboxID}.${sandbox.domain || E2B_DOMAIN}/`, headers: token };
}

export function createE2bApi(endpoints: E2bEndpoints, apiKey: string) {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T; nextToken: string | null }> => {
    const response = await fetch(new URL(path, endpoints.apiUrl), {
      method,
      headers: { "X-API-Key": apiKey, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(90_000),
    });
    const text = await response.text();
    if (!response.ok) {
      const error = parseError(text);
      throw new E2bApiError(response.status, error.message || `HTTP ${response.status}`, error.error_code);
    }
    return { status: response.status, body: (text ? JSON.parse(text) : undefined) as T, nextToken: response.headers.get("x-next-token") };
  };
  return {
    create: async (request: E2bCreate) => (await call<E2bSandbox>("POST", "/sandboxes", request)).body,
    /** Resumes a paused sandbox (201) or returns a running one (200); the timeout is only ever extended. */
    connect: async (sandboxId: string, timeout: number) => {
      const result = await call<E2bSandbox>("POST", `/sandboxes/${encodeURIComponent(sandboxId)}/connect`, { timeout });
      return { sandbox: result.body, resumed: result.status === 201 };
    },
    pause: async (sandboxId: string) => { await call("POST", `/sandboxes/${encodeURIComponent(sandboxId)}/pause`, {}); },
    kill: async (sandboxId: string) => { await call("DELETE", `/sandboxes/${encodeURIComponent(sandboxId)}`); },
    async list(tags: Record<string, string>): Promise<string[]> {
      const ids: string[] = [];
      let nextToken: string | null = null;
      do {
        const query = new URLSearchParams({ metadata: new URLSearchParams(tags).toString(), state: "running,paused", limit: "100", ...(nextToken ? { nextToken } : {}) });
        const page: { body: Array<{ sandboxID: string }>; nextToken: string | null } = await call("GET", `/v2/sandboxes?${query}`);
        ids.push(...page.body.map((sandbox) => sandbox.sandboxID));
        nextToken = page.nextToken;
      } while (nextToken);
      return ids;
    },
    uploadFile: async (sandbox: E2bSandbox, path: string, user: string, content: string) => {
      const address = sandboxAddress(endpoints, sandbox, ENVD_PORT, "https");
      const url = new URL("files", address.url);
      url.searchParams.set("path", path);
      url.searchParams.set("username", user);
      const form = new FormData();
      form.append("file", new Blob([content]), path.split("/").pop());
      const response = await fetch(url, {
        method: "POST",
        headers: { ...address.headers, ...(sandbox.envdAccessToken ? { "X-Access-Token": sandbox.envdAccessToken } : {}) },
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) throw new E2bApiError(response.status, parseError(await response.text()).message || `HTTP ${response.status}`);
    },
  };
}

export type E2bApi = ReturnType<typeof createE2bApi>;

function parseError(text: string): { message?: string; error_code?: string } {
  try {
    const parsed = JSON.parse(text) as { message?: unknown; error_code?: unknown };
    return {
      message: typeof parsed.message === "string" ? parsed.message : undefined,
      error_code: typeof parsed.error_code === "string" ? parsed.error_code : undefined,
    };
  } catch {
    return { message: text.trim().slice(0, 300) || undefined };
  }
}
