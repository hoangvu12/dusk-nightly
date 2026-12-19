// The few HTTP calls the eval makes against a sandbox server: the same routes the app uses.
import type { LibraryFactView, LibraryView } from "../../shared/memory-library.ts";
import type { VaultContact } from "../../shared/vault-contacts.ts";

export function client(base: string) {
  const call = async (method: string, path: string, body?: unknown): Promise<any> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", origin: base },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const parsed = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${parsed.error ?? "?"}`);
    return parsed;
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const library = (botId: string): Promise<LibraryView> => call("GET", `/api/bots/${botId}/library`);

  async function waitTurn(threadId: string, timeoutMs: number): Promise<string> {
    let version: string | undefined;
    let state = "";
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const q = new URLSearchParams({ scope: "turn", ...(version ? { version, wait: "5000" } : {}) });
      const job = await call("GET", `/api/threads/${threadId}/job?${q}`);
      state = job.state;
      if (version !== undefined && ["needs-input", "completed", "failed", "stalled", "idle"].includes(state)) return state;
      if (Date.now() > deadline) return `timeout(${state})`;
      version = String(job.version);
    }
  }

  return {
    call,
    async createBot(name: string, model: string): Promise<{ id: string; threadId: string }> {
      const { bot } = await call("POST", "/api/bots", { name });
      await call("PATCH", `/api/bots/${bot.id}`, { name, modelSelection: { instanceId: "gw", model }, computer: "off", browser: false });
      return { id: bot.id, threadId: bot.threadId };
    },
    /** Uploads a file as the composer does; put `attachedFileTag(saved)` on its own line in a message to attach it. */
    async upload(name: string, mime: string, bytes: Uint8Array): Promise<{ path: string; name: string }> {
      const q = new URLSearchParams({ name, uploadId: crypto.randomUUID() });
      const res = await fetch(`${base}/api/files?${q}`, { method: "POST", headers: { "content-type": mime, origin: base }, body: bytes });
      const parsed = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`POST /api/files -> ${res.status}: ${parsed.error ?? "?"}`);
      return { path: parsed.path, name: parsed.name ?? name };
    },
    async bots(): Promise<Array<{ id: string; name: string }>> {
      return (await call("GET", "/api/bots?messages=0")).bots;
    },
    async newThread(botId: string): Promise<string> {
      const created = await call("POST", `/api/bots/${botId}/tasks`, { select: false });
      return created.task.threadId ?? created.task.id;
    },
    /** Sends one message and waits for the turn; returns the bot's reply text. */
    async say(botId: string, threadId: string, text: string): Promise<{ reply: string; state: string }> {
      const before = (await call("GET", `/api/threads/${threadId}/messages?limit=200`)).messages.length;
      await call("POST", `/api/bots/${botId}/messages`, { text, threadId });
      await sleep(500);
      const state = await waitTurn(threadId, 240_000);
      const after = (await call("GET", `/api/threads/${threadId}/messages?limit=200`)).messages as Array<{ role: string; kind?: string; text?: string }>;
      const reply = after.slice(before).filter((m) => m.role !== "user" && m.kind === "text" && m.text).map((m) => m.text).join("\n");
      return { reply, state };
    },
    async aboutMe(): Promise<string> {
      return (await call("GET", "/api/config")).profile?.aboutMe ?? "";
    },
    library,
    /** What recall_memory finds for these words, from the bot's own library and the shared profile. */
    async searchMemory(botId: string, query: string): Promise<LibraryFactView[]> {
      return (await call("GET", `/api/bots/${botId}/library/search?${new URLSearchParams({ query })}`)).facts;
    },
    async contacts(): Promise<VaultContact[]> {
      return (await call("GET", "/api/vault/contacts")).contacts;
    },
    /** A bot's memory as text by library path: its own live facts, the shared profile, and `review` for lines held
     * for the person's review. */
    async botMemory(botId: string): Promise<Record<string, string>> {
      const view = await library(botId);
      const byPath: Record<string, LibraryFactView[]> = {};
      for (const fact of [...view.facts, ...view.shared]) (byPath[fact.path] ??= []).push(fact);
      return {
        ...Object.fromEntries(Object.entries(byPath).map(([path, facts]) => [path, factLines(facts)])),
        ...(view.review.length ? { review: factLines(view.review) } : {}),
      };
    },
  };
}

export const factLines = (facts: readonly LibraryFactView[]) => facts.map((fact) => `- ${fact.text}`).join("\n");

const attribute = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The line the composer adds for an attached file. */
export const attachedFileTag = (file: { path: string; name: string }) => `<attached-file path="${attribute(file.path)}" name="${attribute(file.name)}" />`;
