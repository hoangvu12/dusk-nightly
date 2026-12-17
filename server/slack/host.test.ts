import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startFakeSlack, type FakeSlack } from "../testing/fake-slack.ts";
import { createSlackApi } from "./api.ts";
import { createSlackHost } from "./host.ts";
import { SlackSecretStore } from "./secrets.ts";

const KEY = "k".repeat(64);
const key = { get: () => KEY, peek: () => KEY };

let fake: FakeSlack;
let dataDir: string;
let appId: string;
let otherAppId: string;
let appToken: string;
let moved: boolean;
let listeners: Set<(change: { type: string; botId?: string }) => void>;
let host: ReturnType<typeof createSlackHost> | null;

beforeEach(async () => {
  fake = await startFakeSlack();
  dataDir = mkdtempSync(join(tmpdir(), "dusk-slack-host-"));
  const api = createSlackApi({ env: { DUSK_SLACK_API_URL: fake.url }, minGapMs: 0 });
  const newApp = async () => (await api.call<{ app_id: string }>("apps.manifest.create", fake.config.access, { manifest: { settings: { socket_mode_enabled: true } } })).app_id;
  appId = await newApp();
  otherAppId = await newApp();
  const secrets = new SlackSecretStore({ dataDir, key });
  const linked = (botId: string, app: string, userId: string, token: string) => secrets.putBot({
    botId, appId: app, teamId: "T0FAKE", clientId: `client-${botId}`, clientSecret: "fake-client-secret", signingSecret: "fake-signing-secret",
    redirectUri: "https://home.example.test/slack/callback", manifestHash: "0".repeat(64),
    botToken: `xoxb-fake-${botId}`, botUserId: userId, appToken: token, createdAt: Date.now(),
  });
  appToken = fake.mintAppToken(appId);
  linked("bot-nova", appId, "U0NOVA", appToken);
  linked("bot-orion", otherAppId, "U0ORION", fake.mintAppToken(otherAppId));
  moved = false;
  listeners = new Set();
  host = null;
});

afterEach(async () => {
  host?.stop();
  await fake.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function start(): void {
  host = createSlackHost({
    dataDir, key, env: { DUSK_SLACK_API_URL: fake.url }, log: () => {},
    bot: (id) => (id === "bot-nova" ? { id, name: "Nova", moved } : id === "bot-orion" ? { id, name: "Orion" } : null),
    messages: () => [],
    onStoreChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    markOutside: () => {},
    createThread: () => "thread-1", threadExists: () => true, send: async () => ({}), react: () => {},
  });
  host.start();
}

describe("Slack host for a bot that moved away", () => {
  it("closes the bot's Socket Mode connection when the bot moves", async () => {
    start();
    await fake.socket.waitForConnection(appId);
    moved = true;
    for (const listener of listeners) listener({ type: "bot", botId: "bot-nova" });
    await expect.poll(() => fake.socket.connections(appId)).toBe(0);
  });

  it("opens no Socket Mode connection at start for a bot that has moved, while a bot that has not connects", async () => {
    moved = true;
    start();
    await fake.socket.waitForConnection(otherAppId);
    expect(fake.callsTo("apps.connections.open").map((call) => call.token)).not.toContain(appToken);
    expect(fake.socket.connections(appId)).toBe(0);
  });
});
