// One stub plays Jev (/jev, the person's own decider.baseUrl) and the Admin's relay (/relay). Disposable home; no network.
import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const RELAY_PATH = "/relay/api/cloud/services/decider";
// What the Admin's relay accepts, pinned here as literals: changing the app's
// copy must fail this test, because the relay would refuse it.
const ROOM_INSTRUCTIONS = "Which bot in this room should answer `new_message`? Choose __everyone__ only when the message needs several members to answer.";
const ROOM_STATE_KEYS = ["room", "humans_in_room", "bots_in_room", "recent_messages", "new_message"];
const KEY_CHECK = {
  state: { purpose: "dusk bot is checking that a decision-model key works." },
  questions: { answer: { type: "noul", instructions: "Is this a connection check?" } },
};
const EXTRACT_KEY_CHECK = {
  seam: "keyCheck",
  fields: { ok: { type: "boolean", description: "Is this a connection check?" } },
  input: { text: "dusk bot is checking that an extraction-model key works." },
};

/** The relay's own check of an extraction body: the key check is the only extraction this test makes. */
function relayExtracts(body: unknown): boolean {
  return JSON.stringify(body) === JSON.stringify(EXTRACT_KEY_CHECK);
}

/** The relay's own check of a decision body. */
function relayTakes(raw: string, body: any): boolean {
  if (Buffer.byteLength(raw) > 64 * 1024 || Buffer.byteLength(JSON.stringify(body.state)) > 24_000) return false;
  if (JSON.stringify({ state: body.state, questions: body.questions }) === JSON.stringify(KEY_CHECK)) return true;
  const ids = Object.keys(body.questions ?? {});
  const question = body.questions?.answer;
  const state = body.state;
  return ids.length === 1 && question?.type === "choice" && question.instructions === ROOM_INSTRUCTIONS &&
    Boolean(state) && typeof state === "object" && Object.keys(state).every((key) => ROOM_STATE_KEYS.includes(key));
}
const INCLUDED = `dusk_decide_${randomBytes(32).toString("base64url")}`;
const OWN = "tsk_own_person_key_5e1c";
let stub: Server;
let relayUrl = "";
const requests: Array<{ side: string; path: string; auth: string; type?: string; refused?: boolean }> = [];
/** The bot the stub picks, at 0.95. */
let pick = "";
let home: string;
let data: string;
let engineDump: string;
let base: string;
let child: ChildProcess;
let log = "";

async function api(method: string, path: string, body?: unknown) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, text };
}

beforeAll(async () => {
  stub = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://stub.test");
      const side = url.pathname.startsWith("/relay/") ? "relay" : url.pathname.startsWith("/jev/") ? "jev" : "";
      const body = JSON.parse(raw || "{}");
      const extracting = url.pathname === `${RELAY_PATH}/v1/extract`;
      const question = body.questions?.answer;
      const auth = String(req.headers.authorization ?? "");
      const refused = side === "relay" && !(extracting ? relayExtracts(body) : relayTakes(raw, body));
      requests.push({ side, path: url.pathname, auth, type: extracting ? "extract" : question?.type, ...(refused ? { refused } : {}) });
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      // Each side knows only its own account and routes: the relay decides and extracts, Jev only decides.
      const routes = side === "relay" ? [`${RELAY_PATH}/v1/systemone`, `${RELAY_PATH}/v1/extract`] : ["/jev/v1/systemone"];
      if (!side || req.method !== "POST" || !routes.includes(url.pathname)) return send(404, { error: { type: "not_found" } });
      if (auth !== (side === "relay" ? `Bearer ${INCLUDED}` : `Bearer ${OWN}`)) return send(401, { error: { type: "invalid_api_key" } });
      if (refused) return send(400, { error: { type: "invalid_request" } });
      if (extracting) return send(200, { values: { ok: true }, model: "clairic" });
      if (question?.type === "noul") return send(200, { answers: { answer: { type: "noul", noul: 0.97 } } });
      const other = Object.keys(question.criteria).find((key) => key !== pick)!;
      send(200, { answers: { answer: { type: "choice", choice: pick, probabilities: { [pick]: 0.95, [other]: 0.05 } } } });
    });
  });
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
  const stubBase = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
  relayUrl = `${stubBase}${RELAY_PATH}`;

  home = mkdtempSync(join(tmpdir(), "dusk-decider-included-"));
  data = join(home, ".duskbot");
  mkdirSync(data, { recursive: true });
  engineDump = join(home, "engine-dump.json");
  writeFileSync(join(data, "config.json"), JSON.stringify({
    instances: {
      quick: {
        driver: "claudeAgent", displayName: "Quick fixture", config: { cli: FAKE_CLAUDE },
        environment: { FAKE_CLAUDE_MODE: "happy", FAKE_CLAUDE_DUMP: engineDump },
      },
    },
    // Where an own key goes: never where the included token goes.
    decider: { baseUrl: `${stubBase}/jev` },
  }));
  const port = await freePortBlock([0, 1]);
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
    cwd: join(SERVER_DIR, ".."),
    env: {
      PATH: process.env.PATH,
      ...(process.env.PATHEXT ? { PATHEXT: process.env.PATHEXT } : {}),
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      HOME: home, USERPROFILE: home, DUSK_DATA_DIR: data, DUSK_PORT: String(port), DUSK_WEBHOOK_PORT: String(port + 1),
      DUSK_CLOUD_DECIDER_URL: relayUrl,
      DUSK_CLOUD_DECIDER_TOKEN: INCLUDED,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => { log += chunk; });
  child.stderr?.on("data", (chunk) => { log += chunk; });
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`the server exited:\n${log}`);
    try { if ((await api("GET", "/api/health")).body?.pid === child.pid) break; } catch {}
    if (Date.now() > deadline) throw new Error(`the server did not start:\n${log}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}, 30_000);

afterAll(async () => {
  if (child) await waitForExit(child, { signal: "SIGTERM" });
  if (stub) await new Promise<void>((resolve) => stub.close(() => resolve()));
  if (home) await removeTempDir(home);
});


describe("Cloud Pro's included decision model", { timeout: 90_000 }, () => {

  it("Test checks the relay with one tiny decision and one tiny extraction; a pasted draft is tested at Jev", async () => {
    const included = await api("POST", "/api/decider/test", {});
    expect(included.body).toMatchObject({ ok: true, extraction: { ok: true } });
    expect(requests.slice(-2)).toMatchObject([{ side: "relay", type: "noul" }, { side: "relay", type: "extract", auth: `Bearer ${INCLUDED}` }]);
    const draft = await api("POST", "/api/decider/test", { key: "tsk_draft_not_known" });
    expect(draft.body).toEqual({ ok: false, reason: "rejected", status: 401 });
    expect(requests.at(-1)).toMatchObject({ side: "jev", auth: "Bearer tsk_draft_not_known" });
    expect(included.text + draft.text).not.toContain(INCLUDED);
  });

});
