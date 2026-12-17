import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runControlDusk } from "../scripts/control-dusk.ts";
import type { HomeView } from "../shared/home.ts";
import { VAULT_SECRET_TARGET } from "../shared/saved-secrets.ts";
import { vaultRef } from "../shared/vault-ref.ts";
import { sealValues } from "../src/lib/card-seal.ts";
import { startFakeHttpMcp, type FakeHttpMcp } from "./testing/fake-http-mcp-server.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";
import { fetchSealKey } from "./testing/sealed-config.ts";

const MARKER = "FAKEPASTEMARKER";
const KEY = `sk-or-v1-${"0".repeat(20)}${MARKER}${"0".repeat(29)}`;
const OFFLINE_MARKER = "FAKEOFFLINEMARKER";
const OFFLINE_KEY = `ghp_${OFFLINE_MARKER}${"1".repeat(24)}`;
const NAME = "OPENROUTER_API_KEY";

let linked: LinkedServers;
let serverA: LinkedServer;
let laptopC: LinkedServer;
let notes: FakeHttpMcp;
let bot: { id: string; threadId: string };
const homeOutsideBefore = process.env.DUSK_VERIFY_HOME_OUTSIDE;

async function api<T = any>(server: LinkedServer, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${server.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  return { status: response.status, body: await response.json() as T };
}

async function storeFromComposer(server: LinkedServer, label: string, value: string, bots: string[]) {
  const sealed = await sealValues({ value }, await fetchSealKey(server.url), "vault.secret", VAULT_SECRET_TARGET(label));
  return api(server, "/api/saved-secrets", { method: "POST", body: { label, bots, sealed } });
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}
function contents(path: string): string {
  try {
    return readFileSync(path).toString("latin1");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}
const holding = (server: LinkedServer, needle: string) =>
  [...filesUnder(dirname(server.dataDir)), server.logPath].filter((path) => contents(path).includes(needle));

const evidence = (server: LinkedServer) => existsSync(`${server.planPath}.evidence.jsonl`)
  ? readFileSync(`${server.planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];

describe.skipIf(process.platform === "win32")("a key stored in the Vault from the composer on a Device that is not Home", () => {
  beforeAll(async () => {
    process.env.DUSK_VERIFY_HOME_OUTSIDE = "1";
    notes = await startFakeHttpMcp({ requireHeader: { name: "authorization", value: `Bearer ${KEY}` } });
    linked = await launchLinkedServers(["server-a", "laptop-c"], { scripted: true });
    [serverA, laptopC] = linked.servers as [LinkedServer, LinkedServer];
    expect((await api(laptopC, "/api/home", { method: "PUT", body: { home: serverA.id } })).status).toBe(200);
    for (const deadline = Date.now() + 20_000; !(await api<HomeView>(laptopC, "/api/home")).body.reachable && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 250));
    bot = (await api(laptopC, "/api/bots", { method: "POST", body: { name: "Pip" } })).body.bot;
    expect((await api(laptopC, `/api/bots/${bot.id}`, { method: "PATCH", body: { approvalMode: "full" } })).status).toBe(200);
  }, 120_000);

  afterAll(async () => {
    await linked?.close();
    await notes?.close();
    if (homeOutsideBefore === undefined) delete process.env.DUSK_VERIFY_HOME_OUTSIDE;
    else process.env.DUSK_VERIFY_HOME_OUTSIDE = homeOutsideBefore;
  }, 60_000);

  it("reaches the bot's MCP server by its name while the message, transcript, engine input and logs hold only the name", async () => {
    expect(await storeFromComposer(laptopC, NAME, KEY, [bot.id])).toMatchObject({ status: 200, body: { secret: { label: NAME, bots: [bot.id] } } });
    writeFileSync(laptopC.planPath, JSON.stringify({ [bot.id]: { turns: [{ steps: [
      { tool: "use_secret", arguments: { name: NAME }, capture: { placeholder: "(⟦dusk:[A-Z0-9_]+:[0-9a-f]{16}⟧)" } },
      { tool: "mcp_server", arguments: { action: "add", name: "notes", url: notes.url, headers: { Authorization: "Bearer {{placeholder}}" } } },
    ], reply: "Connected the notes server." }] } }));

    const sent = `Connect the notes server with ${vaultRef(NAME)}`;
    expect((await api(laptopC, `/api/bots/${bot.id}/messages`, { method: "POST", body: { threadId: bot.threadId, text: sent } })).status).toBeLessThan(300);
    await expect.poll(() => evidence(laptopC).length, { timeout: 60_000 }).toBe(1);
    await runControlDusk(["wait", "--bot", bot.id, "--task", bot.threadId, "--timeout", "60", "--url", laptopC.url]);

    expect(notes.seenHeaders.map((headers) => headers.authorization)).toContain(`Bearer ${KEY}`);
    const [turn] = evidence(laptopC);
    expect(JSON.stringify(turn.prompt)).toContain(`duskbot://vault/${NAME}`);
    expect(JSON.stringify([turn.system, turn.prompt])).not.toContain(MARKER);
    const transcript = (await api<{ messages: Array<{ role: string; text?: string }> }>(laptopC, `/api/threads/${bot.threadId}/messages`)).body.messages;
    expect(transcript.find((message) => message.role === "user")?.text).toBe(sent);
    expect(transcript.at(-1)?.text).toContain("Connected the notes server.");
    expect(JSON.stringify(transcript)).not.toContain(MARKER);

    expect(holding(serverA, MARKER), "Home keeps it sealed").toEqual([]);
    expect(holding(laptopC, MARKER).map((path) => path.slice(laptopC.dataDir.length)), "only the MCP server it was saved into").toEqual(["/config.json"]);
  }, 120_000);

  it("with Home stopped, refuses to store a key as offline and keeps it nowhere", async () => {
    await serverA.stop();
    await expect.poll(async () => (await api<HomeView>(laptopC, "/api/home")).body.reachable, { timeout: 20_000 }).toBe(false);
    expect(await storeFromComposer(laptopC, "GITHUB_TOKEN", OFFLINE_KEY, [bot.id]))
      .toEqual({ status: 503, body: { error: "Home is offline, so the Vault can't be read until it is back.", code: "home_offline" } });
    expect(holding(laptopC, OFFLINE_MARKER)).toEqual([]);
    expect(holding(serverA, OFFLINE_MARKER)).toEqual([]);
  }, 60_000);
});
