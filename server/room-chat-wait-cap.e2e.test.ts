import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SERVER_DIR, "..");
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");

let child: ChildProcess;
let home = "";
let base = "";
let stderr = "";

const api = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
};

const fixture = (displayName: string, environment: Record<string, string>) => ({
  driver: "claudeAgent",
  displayName,
  environment,
  config: { cli: FAKE_CLAUDE },
});

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "dusk-room-wait-cap-"));
  const data = join(home, ".duskbot");
  const staticDir = join(home, "static");
  mkdirSync(data, { recursive: true });
  mkdirSync(join(staticDir, "assets"), { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>Room wait cap test</title>");
  writeFileSync(join(staticDir, "assets", "smoke.css"), "body{}");
  writeFileSync(join(data, "config.json"), JSON.stringify({
    instances: {
      hang: fixture("Hanging teammate", { FAKE_CLAUDE_MODE: "hang" }),
      helper: fixture("Helper", {
        FAKE_CLAUDE_MODE: "happy",
        FAKE_CLAUDE_REPLIES: JSON.stringify(["Here is the summary draft."]),
        FAKE_CLAUDE_REPLY_STATE: join(home, "helper-replies.txt"),
      }),
    },
  }));
  const port = await freePortBlock([0, 1]);
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
    cwd: ROOT,
    env: {
      ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      HOME: home,
      USERPROFILE: home,
      DUSK_PORT: String(port),
      DUSK_WEBHOOK_PORT: String(port + 1),
      DUSK_STATIC_DIR: staticDir,
      // seconds, not minutes: the point of this file is the cap firing
      DUSK_GOAL_WAIT_MAX_MS: "1500",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr!.on("data", (chunk) => (stderr += chunk));

  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}: ${stderr}`);
    try {
      if ((await fetch(`${base}/api/health`)).status === 200) break;
    } catch {
    }
    if (Date.now() >= deadline) throw new Error(`server never became healthy: ${stderr}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
});

afterAll(async () => {
  if (child) await waitForExit(child, { signal: "SIGTERM" });
  if (home) await removeTempDir(home);
});

const createBot = async (name: string, instanceId: string) =>
  (await api("POST", "/api/bots", {
    name,
    modelSelection: { instanceId, model: "claude-sonnet-5" },
    requireAvailableModel: true,
  })).body.bot;

const roomState = async (roomId: string) => {
  const state = (await api("GET", "/api/bots?messages=40")).body;
  const room = state.groups.find((group: { id: string }) => group.id === roomId);
  return { state, room };
};

const holdBusy = async (botId: string, text: string) => {
  expect((await api("POST", `/api/bots/${botId}/messages`, { text })).status).toBe(202);
  await expect.poll(async () => {
    const state = (await api("GET", "/api/bots?messages=0")).body;
    return state.bots.find((bot: { id: string }) => bot.id === botId)?.busy;
  }).toBe(true);
};

describe("the room wait cap", () => {
  it("skips a responder that stays busy past the cap is skipped with the bounded truth, and the next responder still runs", async () => {
    const stuck = await createBot("Stuck", "hang");
    const helper = await createBot("Chat helper", "helper");
    const room = (await api("POST", "/api/groups", {
      name: "Wait cap chat",
      memberIds: [stuck.id, helper.id],
      setup: { bulletin: "" },
    })).body.group;

    await holdBusy(stuck.id, "Never finish this chat");
    expect((await api("POST", `/api/groups/${room.id}/messages`, { text: "Quick check-in" })).status).toBe(202);

    await expect.poll(async () => {
      const { room: current } = await roomState(room.id);
      const messages: Array<{ kind: string; role?: string; from?: { botId?: string }; tool?: { name?: string; ok?: boolean } }> =
        current?.messages ?? [];
      const chip = messages.find((message) =>
        message.kind === "activity" && message.from?.botId === stuck.id && /skipped this round/i.test(message.tool?.name ?? "")
      );
      return {
        working: current?.working,
        chip: chip?.tool?.name,
        chipOk: chip?.tool?.ok,
        waitChips: messages.filter((message) =>
          message.kind === "activity" && message.from?.botId === stuck.id && /another conversation/i.test(message.tool?.name ?? "")
        ).length,
        stuckSpoke: messages.some((message) => message.kind === "text" && message.role === "bot" && message.from?.botId === stuck.id),
        helperSpoke: messages.some((message) => message.kind === "text" && message.role === "bot" && message.from?.botId === helper.id),
      };
    }, { timeout: 20_000 }).toEqual({
      working: false,
      chip: "Stuck stayed busy in another conversation for 1 minute, skipped this round",
      chipOk: false,
      waitChips: 1,
      stuckSpoke: false,
      helperSpoke: true,
    });

    const state = (await api("GET", "/api/bots?messages=0")).body;
    expect(state.bots.find((bot: { id: string }) => bot.id === stuck.id)?.busy).toBe(true);
    expect((await api("POST", `/api/bots/${stuck.id}/interrupt`)).status).toBe(200);
  });
});
