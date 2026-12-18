import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { connect, type Socket } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from "@hpke/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";
import { readHandoffs } from "./testing/handoff-rows.ts";
import { PHONE_SECRET_INFO, phoneSecretAAD, type PhoneSecretContext } from "./phone-secret.ts";
import { createTeamVpsFixture } from "../scripts/testing/team-vps-fixture.ts";
import { SERVER_DIR, ROOT, FAKE_CLAUDE_CLI, TEST_CAPABILITY_KEY, mintTestCapability, chiefRoomRequest, readJsonFileWhenReady } from "./testing/http-fixture.ts";

const PHONE_SECRET_TEST_IDENTITY = {
  type: "duskbot:phone-secret-key",
  version: 1,
  keyId: "taWSR_nZ7ojlH_0Z3tar6Q",
  privateKey: {
    kty: "EC",
    crv: "P-256",
    x: "g8FDXb91acXUNkuxNk7dWDQ0aN2zn6On2HeOGOvZOjs",
    y: "bJelczS0LM82rfXV68PmSJhz2ePosj3fL974XckCpDU",
    d: "5B-SwYLGXc04u4v7YLpzFrwj2JjysBFaJevOPl3h3Zg",
  },
} as const;
const phoneSecretTestSuite = new CipherSuite({
  kem: new DhkemP256HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
});

async function sealPhoneSecretForTest(
  context: Omit<PhoneSecretContext, "encapsulatedKey" | "ciphertext">,
  value: string,
): Promise<PhoneSecretContext> {
  const publicKey = await phoneSecretTestSuite.kem.deserializePublicKey(Buffer.concat([
    Buffer.from([4]),
    Buffer.from(PHONE_SECRET_TEST_IDENTITY.privateKey.x, "base64url"),
    Buffer.from(PHONE_SECRET_TEST_IDENTITY.privateKey.y, "base64url"),
  ]));
  const sender = await phoneSecretTestSuite.createSenderContext({
    recipientPublicKey: publicKey,
    info: new TextEncoder().encode(PHONE_SECRET_INFO),
  });
  const ciphertext = await sender.seal(new TextEncoder().encode(value), phoneSecretAAD(context));
  return {
    ...context,
    encapsulatedKey: Buffer.from(sender.enc).toString("base64url"),
    ciphertext: Buffer.from(ciphertext).toString("base64url"),
  };
}

const expectStoppedTestServerCleanly = (serverChild: ChildProcess, capturedStderr: string): void => {


  const requestedWindowsStop = process.platform === "win32"
    && serverChild.exitCode === null
    && serverChild.signalCode === "SIGTERM";
  expect(serverChild.exitCode === 0 || requestedWindowsStop, capturedStderr).toBe(true);
};

const waitForIsolatedServer = async (
  serverChild: ChildProcess,
  port: number,
  capturedStderr: () => string,
): Promise<void> => {
  const deadline = Date.now() + 20_000;
  let lastObservedHealth = "none";
  for (;;) {
    if (serverChild.exitCode !== null || serverChild.signalCode !== null) {
      throw new Error(
        `isolated server exited before becoming healthy `
        + `(code=${String(serverChild.exitCode)}, signal=${String(serverChild.signalCode)}).\n${capturedStderr()}`,
      );
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.status === 200) {
        const health = await response.json() as { app?: unknown; pid?: unknown; static?: unknown };
        lastObservedHealth = JSON.stringify(health);
        if (health.app === "duskbot" && health.pid === serverChild.pid && health.static === true) return;
      }
    } catch {
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `isolated server never became healthy (last health: ${lastObservedHealth}).\n${capturedStderr()}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const claudePrompts = (file: string): string[] =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
const COMPUTER_FREE_NOTE = "dusk bot computer update: the computer this conversation waited for is free again. Continue the task that parked waiting for it.";

let vps: Awaited<ReturnType<typeof createTeamVpsFixture>>;
beforeAll(async () => { vps = await createTeamVpsFixture(); });
afterAll(async () => { await vps?.close(); });

describe("harness HTTP API", () => {
  it("restores a live unanswered provider question after a server restart", async () => {
    const isolatedHome = mkdtempSync(join(tmpdir(), "dusk-question-restart-"));
    const isolatedData = join(isolatedHome, ".duskbot");
    const isolatedStatic = join(isolatedHome, "static");
    const isolatedDump = join(isolatedHome, "fake-claude-dump.json");
    const isolatedFinishGate = join(isolatedHome, "fake-claude-finish-gate");
    const isolatedPort = await freePortBlock([0, 1]);
    mkdirSync(join(isolatedStatic, "assets"), { recursive: true });
    mkdirSync(isolatedData, { recursive: true });
    writeFileSync(join(isolatedStatic, "index.html"), "<!doctype html><title>Question restart test</title>");
    writeFileSync(join(isolatedStatic, "assets", "smoke.css"), "body{}");
    writeFileSync(join(isolatedData, "config.json"), JSON.stringify({
      features: { llmThreadTitles: false },
      instances: {
        claude: { driver: "claudeAgent", displayName: "Fixture Claude", config: { cli: FAKE_CLAUDE_CLI } },
      },
    }));

    let activeServer: { child: ChildProcess; stderr: () => string } | undefined;
    const startServer = () => {
      let capturedStderr = "";
      const serverChild = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
        cwd: ROOT,
        env: {
          ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
          ...(process.env.PATHEXT ? { PATHEXT: process.env.PATHEXT } : {}),
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          HOME: isolatedHome,
          USERPROFILE: isolatedHome,
          DUSK_PORT: String(isolatedPort),
          DUSK_WEBHOOK_PORT: String(isolatedPort + 1),
          DUSK_STATIC_DIR: isolatedStatic,
          FAKE_CLAUDE_MODE: "hang",
          FAKE_CLAUDE_DUMP: isolatedDump,
          FAKE_CLAUDE_FINISH_GATE: isolatedFinishGate,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      serverChild.stderr!.on("data", (chunk) => (capturedStderr += chunk));
      activeServer = { child: serverChild, stderr: () => capturedStderr };
      return activeServer;
    };
    const isolatedApi = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
      const response = await fetch(`http://127.0.0.1:${isolatedPort}${path}`, {
        method,
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    };
    let questionSocket: Socket | undefined;
    let providerReply: Record<string, unknown> | undefined;
    let socketBuffer = "";
    let requestId = "";
    let cardId = "";

    try {
      let server = startServer();
      await waitForIsolatedServer(server.child, isolatedPort, server.stderr);
      const created = await isolatedApi("POST", "/api/bots", {
        name: "Restart question holder",
        modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
        requireAvailableModel: true,
      });
      expect(created.status).toBe(201);
      const bot = created.body.bot;
      expect((await isolatedApi("PATCH", `/api/bots/${bot.id}`, { approvalMode: "ask" })).status).toBe(200);
      requestId = randomUUID();
      expect((await isolatedApi("POST", `/api/bots/${bot.id}/messages`, {
        text: "Ask me one question, then finish without waiting for my answer.",
      })).status).toBe(202);
      await expect.poll(async () => (await isolatedApi("GET", "/api/bots?messages=40")).body.bots
        .find((candidate: { id: string }) => candidate.id === bot.id)?.busy, { timeout: 5_000 }).toBe(true);

      const dump = z.object({ askSocket: z.string() }).parse(await readJsonFileWhenReady(isolatedDump));
      questionSocket = connect(dump.askSocket);
      questionSocket.on("data", (chunk) => {
        socketBuffer += chunk.toString();
        const newline = socketBuffer.indexOf("\n");
        if (newline === -1) return;
        try { providerReply = JSON.parse(socketBuffer.slice(0, newline)) as Record<string, unknown>; } catch {}
      });
      await new Promise<void>((resolve, reject) => {
        questionSocket!.once("connect", resolve);
        questionSocket!.once("error", reject);
      });
      questionSocket.write(JSON.stringify({
        t: "ask",
        kind: "question",
        id: requestId,
        tool: "AskUserQuestion",
        input: { questions: [{ question: "Which file should I update?", options: [{ label: "README" }, { label: "Guide" }] }] },
      }) + "\n");
      await expect.poll(async () => {
        const messages = (await isolatedApi("GET", `/api/threads/${bot.threadId}/messages`)).body.messages;
        const message = messages.find((candidate: { card?: { requestId?: string } }) => candidate.card?.requestId === requestId);
        if (message) cardId = message.id;
        return Boolean(message);
      }, { timeout: 5_000 }).toBe(true);
      const opened = (await isolatedApi("GET", `/api/threads/${bot.threadId}/messages`)).body.messages
        .find((message: { id: string }) => message.id === cardId);
      expect(opened.card).toMatchObject({ requestType: "question", requestId });
      expect(opened.card.answered).toBeUndefined();

      writeFileSync(isolatedFinishGate, "finish");
      await expect.poll(async () => (await isolatedApi("GET", "/api/bots?messages=0")).body.bots
        .find((candidate: { id: string }) => candidate.id === bot.id)?.busy, { timeout: 5_000 }).toBe(false);
      await expect.poll(() => providerReply, { timeout: 5_000 }).toMatchObject({ behavior: "allow", updatedInput: { answers: {} } });
      const settled = (await isolatedApi("GET", `/api/threads/${bot.threadId}/messages`)).body.messages
        .find((message: { id: string }) => message.id === cardId)?.card;
      expect(settled).toMatchObject({ requestType: "question", requestId });
      expect(settled.answered).toBeUndefined();
      expect(settled.dismissed).toBeUndefined();

      await waitForExit(server.child, { signal: "SIGTERM" });
      expectStoppedTestServerCleanly(server.child, server.stderr());
      activeServer = undefined;
      questionSocket.destroy();
      questionSocket = undefined;

      server = startServer();
      await waitForIsolatedServer(server.child, isolatedPort, server.stderr);
      const restored = (await isolatedApi("GET", `/api/threads/${bot.threadId}/messages`)).body.messages
        .find((message: { id: string }) => message.id === cardId)?.card;
      expect(restored).toMatchObject({ requestType: "question", requestId });
      expect(restored.answered).toBeUndefined();
      expect(restored.dismissed).toBeUndefined();

      const refusedDismiss = await isolatedApi("POST", `/api/bots/${bot.id}/respond`, {
        requestId,
        behavior: "answer",
        dismiss: true,
      });
      expect(refusedDismiss).toMatchObject({
        status: 409,
        body: { error: "answer this question before dismissing it" },
      });
      const afterRefusedDismiss = (await isolatedApi("GET", `/api/threads/${bot.threadId}/messages`)).body.messages
        .find((message: { id: string }) => message.id === cardId)?.card;
      expect(afterRefusedDismiss).toMatchObject({ requestType: "question", requestId });
      expect(afterRefusedDismiss.answered).toBeUndefined();
      expect(afterRefusedDismiss.dismissed).toBeUndefined();

      const completionsBeforeAnswer = (await isolatedApi("GET", `/api/threads/${bot.threadId}/messages`)).body.messages
        .filter((message: { role?: string; kind?: string; text?: string }) =>
          message.role === "bot" && message.kind === "text" && message.text === "fixture turn completed").length;
      rmSync(isolatedFinishGate, { force: true });
      const lateAnswer = await isolatedApi("POST", `/api/bots/${bot.id}/respond`, {
        requestId,
        behavior: "answer",
        message: "README",
      });
      expect(lateAnswer).toMatchObject({
        status: 200,
        body: { ok: true, outcome: "answered", late: true },
      });
      expect(lateAnswer.body.queued).toBeUndefined();
      await expect.poll(async () => (await isolatedApi("GET", "/api/bots?messages=0")).body.bots
        .find((candidate: { id: string }) => candidate.id === bot.id)?.busy, { timeout: 5_000 }).toBe(true);
      await expect.poll(async () => {
        const messages = (await isolatedApi("GET", `/api/threads/${bot.threadId}/messages`)).body.messages;
        const question = messages.find((message: { id: string }) => message.id === cardId)?.card;
        const answerMessage = messages.find((message: { role?: string; text?: string; replyToId?: string }) =>
          message.role === "user" && message.text === "README" && message.replyToId === cardId);
        return { question: question && { answered: question.answered, answeredText: question.answeredText, dismissed: question.dismissed }, hasReply: Boolean(answerMessage) };
      }, { timeout: 5_000 }).toEqual({
        question: { answered: "answer", answeredText: "README", dismissed: false },
        hasReply: true,
      });

      writeFileSync(isolatedFinishGate, "finish");
      await expect.poll(async () => (await isolatedApi("GET", "/api/bots?messages=0")).body.bots
        .find((candidate: { id: string }) => candidate.id === bot.id)?.busy, { timeout: 5_000 }).toBe(false);
      await expect.poll(async () => (await isolatedApi("GET", `/api/threads/${bot.threadId}/messages`)).body.messages
        .filter((message: { role?: string; kind?: string; text?: string }) =>
          message.role === "bot" && message.kind === "text" && message.text === "fixture turn completed").length,
      { timeout: 5_000 }).toBe(completionsBeforeAnswer + 1);
      const afterAnsweredTurn = (await isolatedApi("GET", `/api/threads/${bot.threadId}/messages`)).body.messages
        .find((message: { id: string }) => message.id === cardId)?.card;
      expect(afterAnsweredTurn).toMatchObject({ answered: "answer", answeredText: "README", dismissed: false });
    } finally {
      writeFileSync(isolatedFinishGate, "finish");
      questionSocket?.destroy();
      try {
        if (activeServer) {
          await waitForExit(activeServer.child, { signal: "SIGTERM" });
          expectStoppedTestServerCleanly(activeServer.child, activeServer.stderr());
        }
      } finally {
        await removeTempDir(isolatedHome);
      }
    }
  }, 30_000);

  it("parks the turn at the wait ceiling and resumes when the computer frees", async () => {
    const requestId = randomUUID();
    const section = `Park machine ${requestId.slice(0, 8)}`;

    const isolatedHome = mkdtempSync(join(tmpdir(), "dusk-computer-wait-park-"));
    const isolatedData = join(isolatedHome, ".duskbot");
    const isolatedStatic = join(isolatedHome, "static");
    const isolatedPort = await freePortBlock([0, 1]);
    mkdirSync(join(isolatedStatic, "assets"), { recursive: true });
    mkdirSync(join(isolatedData), { recursive: true });
    writeFileSync(join(isolatedStatic, "index.html"), "<!doctype html><title>Computer wait park test</title>");
    writeFileSync(join(isolatedStatic, "assets", "smoke.css"), "body{}");
    writeFileSync(join(isolatedData, "config.json"), JSON.stringify({
      instances: {
        claude: { driver: "claudeAgent", displayName: "Fixture Claude", config: { cli: FAKE_CLAUDE_CLI } },
      },
    }));
    let isolatedStderr = "";
    const isolatedChild = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: ROOT,
      env: {
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        HOME: isolatedHome,
        USERPROFILE: isolatedHome,
        DUSK_PORT: String(isolatedPort),
        DUSK_WEBHOOK_PORT: String(isolatedPort + 1),
        DUSK_STATIC_DIR: isolatedStatic,
          FAKE_CLAUDE_MODE: "hang",
        FAKE_CLAUDE_USES_CLOUD_COMPUTER: "1",
        FAKE_CLAUDE_PROMPTS: join(isolatedHome, "desktop-prompts.jsonl"),

        DUSK_EXTRA_PATH: vps.localVm.binDir,
        DUSK_VPS_DESKTOP: "cua",
        DUSK_COMPUTER_WAIT_MAX_MS: "2000",
        DUSK_COMPUTER_CALL_WAIT_MS: "500",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    isolatedChild.stderr!.on("data", (chunk) => (isolatedStderr += chunk));
    const isolatedApi = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
      const response = await fetch(`http://127.0.0.1:${isolatedPort}${path}`, {
        method,
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    };
    const promptsOnParkBox = () => {
      return claudePrompts(join(isolatedHome, "desktop-prompts.jsonl")).length;
    };
    let botId = "";
    let holderThreadId = "";
    let siblingThreadId = "";
    let stoppedThreadId = "";
    let roomBotId = "";
    let roomId = "";
    try {
      await waitForIsolatedServer(isolatedChild, isolatedPort, () => isolatedStderr);
      expect((await isolatedApi("PUT", "/api/config", { vps: { sshAlias: "fixture-vps", independentScreens: false } })).status).toBe(200);
      const bot = (await isolatedApi("POST", "/api/bots", {
        name: "Park holder", section,
        modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
      })).body.bot;
      botId = bot.id;
      holderThreadId = bot.threadId;
      expect((await isolatedApi("POST", "/api/team-computers", { requestId, name: "Park desktop", acknowledgeCost: true })).status).toBe(201);
      expect((await isolatedApi("PATCH", `/api/team-computers/${requestId}`, { section, acknowledgeSharedAccess: true })).status).toBe(200);
      expect((await isolatedApi("POST", `/api/bots/${botId}/messages`, { text: "hold the desktop forever" })).status).toBe(202);
      await expect.poll(promptsOnParkBox, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      const sibling = (await isolatedApi("POST", `/api/bots/${botId}/tasks`, { title: "Waiting sibling" })).body.task;
      siblingThreadId = sibling.threadId;
      expect((await isolatedApi("POST", `/api/bots/${botId}/messages`, { text: "wait past the ceiling", threadId: sibling.threadId })).status).toBe(202);
      await expect.poll(async () => JSON.stringify((await isolatedApi("GET", `/api/threads/${sibling.threadId}/messages`)).body),
        { timeout: 5_000 }).toMatch(/Waiting for its turn on this computer/);
      await expect.poll(async () => JSON.stringify((await isolatedApi("GET", `/api/threads/${sibling.threadId}/messages`)).body),
        { timeout: 8_000 }).toMatch(/Parked: it continues automatically when the computer is free/);
      const siblingMessages: Array<{ tool?: { name?: string; ok?: boolean } }> =
        (await isolatedApi("GET", `/api/threads/${sibling.threadId}/messages`)).body.messages;
      expect(siblingMessages.some((message) => (message.tool?.name ?? "").startsWith("Waiting for its turn on this computer"))).toBe(true);
      const parkedChip = siblingMessages.find((message) => (message.tool?.name ?? "").startsWith("Computer still busy after "));
      expect(parkedChip?.tool?.ok).toBe(true);
      const waitEvents = ((await isolatedApi("GET", `/api/threads/${sibling.threadId}/events`)).body.entries as Array<{ kind: string; data: any }>)
        .filter((entry) => entry.kind === "runtime").map((entry) => entry.data);
      expect(waitEvents.find((event) => event.type === "turn.wait_started")).toMatchObject({
        holder: { name: "Park holder" },
        resource: expect.stringMatching(/^computer:/),
      });
      expect(waitEvents.find((event) => event.type === "turn.wait_ended")).toMatchObject({
        holder: { name: "Park holder" },
        outcome: "parked",
      });
      expect(waitEvents.find((event) => event.type === "turn.wait_ended").waitedMs).toBeGreaterThanOrEqual(0);
      await expect.poll(async () => {
        const task = (await isolatedApi("GET", "/api/bots?messages=0")).body.bots
          .find((entry: any) => entry.id === botId)?.tasks.find((task: any) => task.threadId === sibling.threadId);
        return task ? `${task.busy}:${task.activity}` : "";
      }, { timeout: 5_000 }).toBe("false:parked.computer");
      const settledMessages = (await isolatedApi("GET", `/api/threads/${sibling.threadId}/messages`)).body.messages;
      expect(settledMessages.filter((message: any) => message.tool?.ok === false && /Computer still busy|Parked/.test(message.tool.name))).toHaveLength(0);

      expect((await isolatedApi("POST", `/api/bots/${botId}/interrupt`, { threadId: holderThreadId })).status).toBe(200);
      await expect.poll(promptsOnParkBox, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);

      const roomBot = (await isolatedApi("POST", "/api/bots", {
        name: "Park room speaker", section,
        modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
      })).body.bot;
      roomBotId = roomBot.id;
      const room = (await isolatedApi("POST", "/api/groups", {
        name: "Park room", memberIds: [roomBot.id],
        setup: { bulletin: "", defaultResponder: { kind: "member", botId: roomBot.id } },
      })).body.group;
      roomId = room.id;

      const roomRows = () => readHandoffs(isolatedData).filter((node) => node.threadId === room.threadId)
        .map((node) => [node.botId, node.parentId ?? null, node.status, node.executions, node.continuation?.note ?? null]);
      expect((await isolatedApi("POST", `/api/groups/${room.id}/messages`, { text: "wait for the same occupied desktop" })).status).toBe(202);
      await expect.poll(async () => JSON.stringify((await isolatedApi("GET", `/api/threads/${room.threadId}/messages`)).body),
        { timeout: 8_000 }).toMatch(/Parked: it continues automatically when the computer is free/);
      await expect.poll(roomRows, { timeout: 5_000 }).toEqual([[roomBot.id, null, "queued", 1, COMPUTER_FREE_NOTE]]);
      const roomMessages = (await isolatedApi("GET", `/api/threads/${room.threadId}/messages`)).body.messages;
      expect(roomMessages.filter((message: any) => message.tool?.ok === false && /Computer still busy|Parked/.test(message.tool.name))).toHaveLength(0);
      await expect.poll(async () => {
        const roomEvents = (await isolatedApi("GET", `/api/threads/${room.threadId}/events`)).body.entries;
        return roomEvents.filter((entry: any) => entry.kind === "runtime" && entry.data.type === "turn.wait_ended");
      }, { timeout: 5_000 }).toMatchObject([{ data: { outcome: "parked" } }]);

      expect((await isolatedApi("POST", `/api/bots/${botId}/interrupt`, { threadId: sibling.threadId })).status).toBe(200);
      await expect.poll(promptsOnParkBox, { timeout: 10_000 }).toBeGreaterThanOrEqual(5);
      await expect.poll(roomRows, { timeout: 5_000 }).toEqual([[roomBot.id, null, "running", 2, null]]);
      expect(claudePrompts(join(isolatedHome, "desktop-prompts.jsonl")).at(-1)).toContain("Continue the task that parked waiting for it");

      expect((await isolatedApi("POST", `/api/bots/${botId}/messages`, { text: "wait past the ceiling a second time", threadId: siblingThreadId })).status).toBe(202);
      await expect.poll(async () => JSON.stringify((await isolatedApi("GET", `/api/threads/${siblingThreadId}/messages`)).body),
        { timeout: 8_000 }).toMatch(/wait past the ceiling a second time[\s\S]*Parked: it continues automatically when the computer is free/);

      await expect.poll(async () => (await isolatedApi("GET", "/api/bots?messages=0")).body.bots
        .find((entry: any) => entry.id === botId)?.tasks.find((task: any) => task.threadId === siblingThreadId)?.activity,
      { timeout: 8_000 }).toBe("parked.computer");
      expect((await isolatedApi("POST", `/api/bots/${botId}/messages`, { text: "newer work replaces the parked wait", threadId: siblingThreadId })).status).toBe(202);
      expect((await isolatedApi("POST", `/api/groups/${roomId}/interrupt`, {})).status).toBe(200);
      await expect.poll(promptsOnParkBox, { timeout: 10_000 }).toBeGreaterThanOrEqual(7);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect(promptsOnParkBox()).toBe(7);
      expect(roomRows()).toEqual([[roomBot.id, null, "cancelled", 2, null]]);
      await expect.poll(async () => {
        const task = (await isolatedApi("GET", "/api/bots?messages=0")).body.bots
          .find((entry: any) => entry.id === botId)?.tasks.find((task: any) => task.threadId === siblingThreadId);
        return task ? task.busy : "";
      }, { timeout: 5_000 }).toBe(true);

      const stoppedTask = (await isolatedApi("POST", `/api/bots/${botId}/tasks`, { title: "Stopped parked wait" })).body.task;
      stoppedThreadId = stoppedTask.threadId;
      expect((await isolatedApi("POST", `/api/bots/${botId}/messages`, { text: "park then stop this direct task", threadId: stoppedThreadId })).status).toBe(202);
      await expect.poll(async () => (await isolatedApi("GET", "/api/bots?messages=0")).body.bots
        .find((entry: any) => entry.id === botId)?.tasks.find((task: any) => task.threadId === stoppedThreadId)?.activity,
      { timeout: 8_000 }).toBe("parked.computer");
      expect((await isolatedApi("POST", `/api/bots/${botId}/interrupt`, { threadId: stoppedThreadId })).status).toBe(200);
      expect((await isolatedApi("GET", "/api/bots?messages=0")).body.bots
        .find((entry: any) => entry.id === botId)?.tasks.find((task: any) => task.threadId === stoppedThreadId)?.activity).toBe("idle");
      expect((await isolatedApi("POST", `/api/groups/${roomId}/messages`, { text: "park then stop this room" })).status).toBe(202);
      await expect.poll(async () => JSON.stringify((await isolatedApi("GET", `/api/threads/${room.threadId}/messages`)).body),
        { timeout: 8_000 }).toMatch(/park then stop this room[\s\S]*Parked: it continues automatically when the computer is free/);
      await expect.poll(roomRows, { timeout: 5_000 }).toEqual([[roomBot.id, null, "cancelled", 2, null], [roomBot.id, null, "queued", 1, COMPUTER_FREE_NOTE]]);
      expect((await isolatedApi("POST", `/api/groups/${roomId}/interrupt`, {})).status).toBe(200);
      await expect.poll(roomRows, { timeout: 5_000 }).toEqual([[roomBot.id, null, "cancelled", 2, null], [roomBot.id, null, "cancelled", 1, COMPUTER_FREE_NOTE]]);
      const beforeFreed = promptsOnParkBox();
      expect((await isolatedApi("POST", `/api/bots/${botId}/interrupt`, { threadId: siblingThreadId })).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect(promptsOnParkBox(), `nothing stopped resumes once the computer frees: ${claudePrompts(join(isolatedHome, "desktop-prompts.jsonl")).slice(beforeFreed).join("\n").slice(-1_500)}`).toBe(beforeFreed);
      expect((await isolatedApi("GET", "/api/bots?messages=0")).body.bots
        .find((entry: any) => entry.id === botId)?.tasks.find((task: any) => task.threadId === stoppedThreadId)?.busy).toBe(false);

    } finally {
      await isolatedApi("POST", `/api/groups/${roomId}/interrupt`, {}).catch(() => undefined);
      await isolatedApi("POST", `/api/bots/${roomBotId}/interrupt`, {}).catch(() => undefined);
      await isolatedApi("POST", `/api/bots/${botId}/interrupt`, { threadId: holderThreadId }).catch(() => undefined);
      await isolatedApi("POST", `/api/bots/${botId}/interrupt`, { threadId: siblingThreadId }).catch(() => undefined);
      if (stoppedThreadId) await isolatedApi("POST", `/api/bots/${botId}/interrupt`, { threadId: stoppedThreadId }).catch(() => undefined);
      await isolatedApi("DELETE", `/api/bots/${botId}`).catch(() => undefined);
      await isolatedApi("PUT", "/api/config", { vps: { sshAlias: "", independentScreens: true } }).catch(() => undefined);
      await waitForExit(isolatedChild, { signal: "SIGTERM" });
      await removeTempDir(isolatedHome);
    }
    expectStoppedTestServerCleanly(isolatedChild, isolatedStderr);
  }, 75_000);

  it("routes a goal run around a member parked at the computer wait ceiling and never runs that step again", async () => {
    const requestId = randomUUID();
    const section = `Park goal machine ${requestId.slice(0, 8)}`;

    const isolatedHome = mkdtempSync(join(tmpdir(), "dusk-computer-wait-goal-"));
    const isolatedData = join(isolatedHome, ".duskbot");
    const isolatedStatic = join(isolatedHome, "static");
    const isolatedPort = await freePortBlock([0, 1]);
    const leadReplies = [
      [
        "Parker should do the desktop work.",
        '<dusk-goal>{"status":"continue",',
        '"next":"Parker","instruction":"Use the shared desktop","detail":"Delegated to Parker"}</dusk-goal>',
      ].join("\n"),
      [
        "The desktop stayed busy, so I finished without it.",
        '<dusk-goal>{"status":"completed",',
        '"detail":"Parker parked at the computer; the lead finished the goal directly."}</dusk-goal>',
      ].join("\n"),
    ];
    mkdirSync(join(isolatedStatic, "assets"), { recursive: true });
    mkdirSync(isolatedData, { recursive: true });
    writeFileSync(join(isolatedStatic, "index.html"), "<!doctype html><title>Computer wait goal test</title>");
    writeFileSync(join(isolatedStatic, "assets", "smoke.css"), "body{}");
    writeFileSync(join(isolatedData, "config.json"), JSON.stringify({
      instances: {
        holder: {
          driver: "claudeAgent",
          displayName: "Fixture holder",
          environment: { FAKE_CLAUDE_MODE: "hang", FAKE_CLAUDE_USES_CLOUD_COMPUTER: "1", FAKE_CLAUDE_PROMPTS: join(isolatedHome, "desktop-prompts.jsonl") },
          config: { cli: FAKE_CLAUDE_CLI },
        },
        lead: {
          driver: "claudeAgent",
          displayName: "Fixture lead",
          environment: {
            FAKE_CLAUDE_MODE: "happy",
            FAKE_CLAUDE_REPLIES: JSON.stringify(leadReplies),
            FAKE_CLAUDE_REPLY_STATE: join(isolatedHome, "lead-replies.txt"),
          },
          config: { cli: FAKE_CLAUDE_CLI },
        },
        worker: {
          driver: "claudeAgent",
          displayName: "Fixture worker",
          environment: {
            FAKE_CLAUDE_PROMPTS: join(isolatedHome, "desktop-prompts.jsonl"),
            FAKE_CLAUDE_USES_CLOUD_COMPUTER: "1",
            FAKE_CLAUDE_MODE: "hang",
          },
          config: { cli: FAKE_CLAUDE_CLI },
        },
      },
    }));
    let isolatedStderr = "";
    const isolatedChild = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: ROOT,
      env: {
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        HOME: isolatedHome,
        USERPROFILE: isolatedHome,
        DUSK_PORT: String(isolatedPort),
        DUSK_WEBHOOK_PORT: String(isolatedPort + 1),
        DUSK_STATIC_DIR: isolatedStatic,
          DUSK_EXTRA_PATH: vps.localVm.binDir,
        DUSK_VPS_DESKTOP: "cua",
        DUSK_COMPUTER_WAIT_MAX_MS: "2000",
        DUSK_COMPUTER_CALL_WAIT_MS: "500",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    isolatedChild.stderr!.on("data", (chunk) => (isolatedStderr += chunk));
    const isolatedApi = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
      const response = await fetch(`http://127.0.0.1:${isolatedPort}${path}`, {
        method,
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    };
    const promptsOnGoalBox = () => {
      return claudePrompts(join(isolatedHome, "desktop-prompts.jsonl")).length;
    };
    const goalCard = async () => {
      const state = (await isolatedApi("GET", "/api/bots?messages=40")).body;
      const room = state.groups.find((group: any) => group.id === roomId);
      const card = room?.messages.find((message: any) => message.kind === "goal.run");
      return { working: room?.working, card };
    };
    const parkedChips = async () => {
      const state = (await isolatedApi("GET", "/api/bots?messages=40")).body;
      const room = state.groups.find((group: any) => group.id === roomId);
      return (room?.messages ?? []).filter((message: any) =>
        typeof message.tool?.name === "string" && message.tool.name.startsWith("Computer still busy after "),
      );
    };
    let holderBotId = "";
    let holderThreadId = "";
    let leadId = "";
    let workerId = "";
    let roomId = "";
    try {
      await waitForIsolatedServer(isolatedChild, isolatedPort, () => isolatedStderr);
      expect((await isolatedApi("PUT", "/api/config", { vps: { sshAlias: "fixture-vps", independentScreens: false } })).status).toBe(200);
      const holder = (await isolatedApi("POST", "/api/bots", {
        name: "Goal park holder", section,
        modelSelection: { instanceId: "holder", model: "claude-sonnet-5" },
      })).body.bot;
      holderBotId = holder.id;
      holderThreadId = holder.threadId;
      const lead = (await isolatedApi("POST", "/api/bots", {
        name: "Goal lead", section,
        modelSelection: { instanceId: "lead", model: "claude-sonnet-5" },
      })).body.bot;
      leadId = lead.id;

      expect((await isolatedApi("PATCH", `/api/bots/${leadId}`, { computer: "off" })).status).toBe(200);
      expect((await isolatedApi("POST", "/api/team-computers", { requestId, name: "Goal park desktop", acknowledgeCost: true })).status).toBe(201);
      expect((await isolatedApi("PATCH", `/api/team-computers/${requestId}`, { section, acknowledgeSharedAccess: true })).status).toBe(200);
      expect((await isolatedApi("POST", `/api/bots/${holderBotId}/messages`, { text: "hold the desktop forever" })).status).toBe(202);
      await expect.poll(promptsOnGoalBox, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      const worker = (await isolatedApi("POST", "/api/bots", {
        name: "Parker", section,
        modelSelection: { instanceId: "worker", model: "claude-sonnet-5" },
      })).body.bot;
      workerId = worker.id;
      const room = (await isolatedApi("POST", "/api/groups", {
        name: "Goal park room", memberIds: [leadId, workerId], section,
        setup: { bulletin: "", defaultResponder: { kind: "member", botId: leadId } },
      })).body.group;
      roomId = room.id;
      expect((await isolatedApi("POST", `/api/groups/${roomId}/messages`, {
        text: "Finish the report using the shared desktop",
        mode: "goal",
      })).status).toBe(202);

      const goalRows = () => readHandoffs(isolatedData).filter((node) => node.threadId === room.threadId)
        .map((node) => [node.botId, node.parentId ?? null, node.status, node.executions, node.continuation?.note ?? null]);
      await expect.poll(async () => {
        const { working, card } = await goalCard();
        return { working, status: card?.goalRun?.status, detail: card?.goalRun?.detail, turnCount: card?.goalRun?.turnCount, rows: goalRows() };
      }, { timeout: 15_000 }).toEqual({
        working: false,
        status: "completed",
        detail: "Parker parked at the computer; the lead finished the goal directly.",
        turnCount: 3,
        rows: [[leadId, null, "completed", 1, null], [workerId, null, "failed", 1, null], [leadId, null, "completed", 1, null]],
      });
      expect((await parkedChips()).length).toBe(1);
      expect((await parkedChips()).every((message: any) => message.tool?.ok === true)).toBe(true);

      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect((await parkedChips()).length).toBe(1);

      expect((await isolatedApi("POST", `/api/bots/${holderBotId}/interrupt`, { threadId: holderThreadId })).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect(promptsOnGoalBox(), "the holder, and the worker's one start: its parked step never runs again").toBe(2);
      expect(goalRows()).toHaveLength(3);
      expect((await goalCard()).working).toBe(false);
    } finally {
      await isolatedApi("POST", `/api/groups/${roomId}/interrupt`, {}).catch(() => undefined);
      await isolatedApi("POST", `/api/bots/${holderBotId}/interrupt`, {}).catch(() => undefined);
      await isolatedApi("POST", `/api/bots/${leadId}/interrupt`, {}).catch(() => undefined);
      await isolatedApi("POST", `/api/bots/${workerId}/interrupt`, {}).catch(() => undefined);
      await isolatedApi("DELETE", `/api/groups/${roomId}`).catch(() => undefined);
      for (const botId of [holderBotId, leadId, workerId]) await isolatedApi("DELETE", `/api/bots/${botId}`).catch(() => undefined);
      await isolatedApi("PUT", "/api/config", { vps: { sshAlias: "", independentScreens: true } }).catch(() => undefined);
      await waitForExit(isolatedChild, { signal: "SIGTERM" });
      await removeTempDir(isolatedHome);
    }
    expectStoppedTestServerCleanly(isolatedChild, isolatedStderr);
  }, 75_000);

  it("carries a Full bot's access across engines silently, and keeps Custom bots on Codex", async () => {
    const isolatedHome = mkdtempSync(join(tmpdir(), "dusk-trusted-mode-model-"));
    const isolatedData = join(isolatedHome, ".duskbot");
    const isolatedStatic = join(isolatedHome, "static");
    const isolatedPort = await freePortBlock([0, 1]);
    mkdirSync(join(isolatedStatic, "assets"), { recursive: true });
    mkdirSync(isolatedData, { recursive: true });
    writeFileSync(join(isolatedStatic, "index.html"), "<!doctype html><title>Trusted mode model test</title>");
    writeFileSync(join(isolatedStatic, "assets", "smoke.css"), "body{}");
    writeFileSync(join(isolatedData, "config.json"), JSON.stringify({
      instances: {
        codex: { driver: "codex", displayName: "Fixture Codex", config: { cli: join(isolatedHome, "missing-codex") } },
        claude: { driver: "claudeAgent", displayName: "Fixture Claude", config: { cli: FAKE_CLAUDE_CLI } },
      },
    }));
    const trustedBots = (["full", "custom"] as const).map((approvalMode, index) => ({
      id: `${approvalMode}-model-guard`,
      threadId: `${approvalMode}-model-thread`,
      name: `${approvalMode} model guard`,
      title: "",
      description: "",
      notifications: true,
      color: "blue",
      unread: false,
      modelSelection: { instanceId: "codex", model: "fixture-codex-model" },
      resumeCursors: {},
      createdAt: index + 1,
      approvalMode,
      autoApprove: false,
    }));

    const carrier = { ...trustedBots[0], id: "full-carry", threadId: "full-carry-thread", name: "full carrier", createdAt: 3 };

    const customThread = { ...trustedBots[0], id: "custom-thread", threadId: "custom-thread-main", name: "custom thread", createdAt: 4,
      approvalMode: "ask", tasks: [
        { threadId: "custom-thread-main", title: "Main", createdAt: 4, resumeCursors: {} },
        { threadId: "custom-thread-own", title: "Own Custom", createdAt: 5, resumeCursors: {}, approvalMode: "custom", autoApprove: false },
      ] };
    writeFileSync(join(isolatedData, "bots.json"), JSON.stringify([...trustedBots, carrier, customThread]));

    let isolatedStderr = "";
    const isolatedChild = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: ROOT,
      env: {
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
        ...(process.env.PATHEXT ? { PATHEXT: process.env.PATHEXT } : {}),
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        HOME: isolatedHome,
        USERPROFILE: isolatedHome,
        DUSK_PORT: String(isolatedPort),
        DUSK_WEBHOOK_PORT: String(isolatedPort + 1),
        DUSK_STATIC_DIR: isolatedStatic,
        FAKE_CLAUDE_MODE: "hang",
        FAKE_CLAUDE_DUMP: join(isolatedHome, "fake-claude-dump.json"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    isolatedChild.stderr!.on("data", (chunk) => (isolatedStderr += chunk));
    const isolatedApi = async (method: string, path: string, body?: unknown): Promise<{
      status: number;
      body: any;
    }> => {
      const response = await fetch(`http://127.0.0.1:${isolatedPort}${path}`, {
        method,
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    };

    try {
      await waitForIsolatedServer(isolatedChild, isolatedPort, () => isolatedStderr);
      const instances = (await isolatedApi("GET", "/api/instances")).body.instances;
      const claude = instances.find((instance: { instanceId: string }) => instance.instanceId === "claude");
      const targetSelection = { instanceId: claude.instanceId, model: claude.models.default };

      const carried = await isolatedApi("PATCH", `/api/bots/${carrier.id}/model`, targetSelection);
      expect(carried.status, JSON.stringify(carried.body)).toBe(200);
      const afterCarry = (await isolatedApi("GET", "/api/bots?messages=0")).body.bots.find(
        (candidate: { id: string }) => candidate.id === carrier.id,
      );
      expect(afterCarry).toMatchObject({ approvalMode: "full", modelSelection: targetSelection });
      const carriedThread = afterCarry.tasks.find((task: { threadId: string }) => task.threadId === carrier.threadId);
      expect(carriedThread.modelSelection).toEqual(targetSelection);
      expect(carriedThread.approvalMode ?? afterCarry.approvalMode).toBe("full");

      for (const seeded of trustedBots.filter((candidate) => candidate.approvalMode === "custom")) {
        const rejected = await isolatedApi("PATCH", `/api/bots/${seeded.id}/model`, targetSelection);
        expect(rejected.status, seeded.approvalMode).toBe(400);
        expect(rejected.body.error).toMatch(/requires choosing Ask first/i);
        const scoped = await isolatedApi("PATCH", `/api/bots/${seeded.id}/tasks/${seeded.threadId}`, {
          modelSelection: targetSelection, updateBotDefault: true, approvalMode: "ask",
        });
        expect(scoped.status, seeded.approvalMode).toBe(403);
        expect(scoped.body.error).toMatch(/Custom approval|resetApprovalToAsk/i);
        const unchanged = (await isolatedApi("GET", "/api/bots?messages=0")).body.bots.find(
          (candidate: { id: string }) => candidate.id === seeded.id,
        );
        expect(unchanged).toMatchObject({
          approvalMode: seeded.approvalMode,
          modelSelection: seeded.modelSelection,
        });
        expect(unchanged.tasks.find((task: { threadId: string }) => task.threadId === seeded.threadId).modelSelection).toEqual(seeded.modelSelection);
      }

      const full = trustedBots.find(candidate => candidate.approvalMode === "full")!;
      const sibling = (await isolatedApi("POST", `/api/bots/${full.id}/tasks`, { title: "Follows the bot" })).body.task;
      for (const body of [
        { resetApprovalToAsk: true },
        { modelSelection: targetSelection, resetApprovalToAsk: "yes" },
        { modelSelection: targetSelection, resetApprovalToAsk: true, approvalMode: "auto" },
        { modelSelection: targetSelection, resetApprovalToAsk: true, updateBotDefault: "yes" },
        { modelSelection: { ...targetSelection, effort: "turbo" }, resetApprovalToAsk: true },
      ]) {
        expect((await isolatedApi("PATCH", `/api/bots/${full.id}/tasks/${full.threadId}`, body)).status).toBe(400);
      }
      const sameProvider = await isolatedApi("PATCH", `/api/bots/${full.id}/tasks/${full.threadId}`, {
        modelSelection: { ...full.modelSelection, model: "another-model" },
      });
      expect(sameProvider.status).toBe(200);
      expect(sameProvider.body.task.approvalMode ?? sameProvider.body.bot.approvalMode).toBe("full");
      const switched = await isolatedApi("PATCH", `/api/bots/${full.id}/tasks/${full.threadId}`, {
        modelSelection: targetSelection, updateBotDefault: true, resetApprovalToAsk: true,
      });
      expect(switched.status).toBe(200);
      expect(switched.body.bot).toMatchObject({ modelSelection: targetSelection, approvalMode: "ask", autoApprove: false });
      expect(switched.body.task).toMatchObject({ modelSelection: targetSelection, approvalMode: "ask", alwaysAllow: [] });
      expect(switched.body.bot.tasks.find((task: { threadId: string }) => task.threadId === sibling.threadId))
        .toMatchObject({ modelSelection: targetSelection, followsBotModel: true, approvalMode: "full" });
      const created = await isolatedApi("POST", `/api/bots/${full.id}/tasks`, { title: "New defaults" });
      expect(created.body.task).toMatchObject({ modelSelection: targetSelection, approvalMode: "ask" });
      const refusedCustom = trustedBots.find(candidate => candidate.approvalMode === "custom")!;
      expect((await isolatedApi("PATCH", `/api/bots/${refusedCustom.id}/tasks/${refusedCustom.threadId}`, {
        modelSelection: targetSelection, resetApprovalToAsk: true,
      })).status).toBe(403);

      const custom = trustedBots.find((candidate) => candidate.approvalMode === "custom")!;
      for (const body of [
        { approvalMode: "ask" },
        { approvalMode: "auto" },
        { autoApprove: false },
        { autoApprove: true },
      ]) {
        const rejected = await isolatedApi("PATCH", `/api/bots/${custom.id}`, body);
        expect(rejected.status, JSON.stringify(body)).toBe(403);
        expect(rejected.body.error).toMatch(/packaged desktop app/i);
      }
      const stillCustom = (await isolatedApi("GET", "/api/bots?messages=0")).body.bots.find(
        (candidate: { id: string }) => candidate.id === custom.id,
      );
      expect(stillCustom).toMatchObject({ approvalMode: "custom", autoApprove: false });
      for (const approvalMode of ["ask", "auto", "full"]) {
        const rejected = await isolatedApi("PATCH", `/api/bots/${customThread.id}`, { approvalMode, applyToAllThreads: true });
        expect(rejected.status, approvalMode).toBe(403);
        expect(rejected.body.error).toMatch(/packaged desktop app/i);
        expect((await isolatedApi("PATCH", `/api/bots/${custom.id}`, { approvalMode, applyToAllThreads: true })).status, approvalMode).toBe(403);
      }
      const keptCustom = (await isolatedApi("GET", "/api/bots?messages=0")).body.bots.find(
        (candidate: { id: string }) => candidate.id === customThread.id,
      );
      expect(keptCustom.approvalMode).toBe("ask");
      expect(keptCustom.tasks.find((task: { threadId: string }) => task.threadId === "custom-thread-own").approvalMode).toBe("custom");
    } finally {
      await waitForExit(isolatedChild, { signal: "SIGTERM" });
      await removeTempDir(isolatedHome);
    }
    expectStoppedTestServerCleanly(isolatedChild, isolatedStderr);
  }, 30_000);

  it("keeps credential-card ownership stable while an encrypted phone save is in flight", async () => {
    const isolatedHome = mkdtempSync(join(tmpdir(), "dusk-phone-secret-races-"));
    const isolatedData = join(isolatedHome, ".duskbot");
    const isolatedStatic = join(isolatedHome, "static");
    const isolatedGate = join(isolatedHome, "credential-gate");
    const isolatedPort = await freePortBlock([0, 1]);
    const isolatedDump = join(isolatedHome, "fake-claude-dump.json");
    const releaseFile = join(isolatedGate, "release");
    mkdirSync(join(isolatedStatic, "assets"), { recursive: true });
    mkdirSync(isolatedData, { recursive: true });
    mkdirSync(isolatedGate, { recursive: true });
    writeFileSync(join(isolatedStatic, "index.html"), "<!doctype html><title>Phone secret race test</title>");
    writeFileSync(join(isolatedStatic, "assets", "smoke.css"), "body{}");
    writeFileSync(join(isolatedData, "config.json"), JSON.stringify({
      instances: {
        claude: { driver: "claudeAgent", displayName: "Fixture Claude", config: { cli: FAKE_CLAUDE_CLI } },
      },
    }));

    const desktopPrelude = `data:text/javascript,${encodeURIComponent(`
      const { existsSync, writeFileSync } = await import("node:fs");
      const { join } = await import("node:path");
      const identity = ${JSON.stringify(PHONE_SECRET_TEST_IDENTITY)};
      const gate = ${JSON.stringify(isolatedGate)};
      const release = ${JSON.stringify(releaseFile)};
      const { EventEmitter } = await import("node:events");
      const messages = new EventEmitter();
      let saves = Promise.resolve();
      const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      Object.defineProperty(process, "parentPort", {
        value: {
          on(event, callback) {
            if (event !== "message") return;
            messages.on(event, callback);
            queueMicrotask(() => callback({ data: identity }));
          },
          postMessage(message) {
            if (message?.type !== "duskbot:phone-secret-save") return;
            writeFileSync(join(gate, message.requestId + ".started"), message.target);
            saves = saves.then(async () => {
              while (!existsSync(release)) await delay(10);
              try {
                const patch = message.target === "openaiImageApiKey"
                  ? { imageGen: { key: message.value } }
                  : null;
                if (!patch) throw new Error("unsupported test credential target");
                const response = await fetch(
                  "http://127.0.0.1:" + process.env.DUSK_PORT + "/api/config?secretStorage=external",
                  {
                    method: "PUT",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(patch),
                  },
                );
                const body = await response.json().catch(() => null);
                if (!response.ok) throw new Error(body?.error || "credential config failed");
                messages.emit("message", { data: {
                  type: "duskbot:phone-secret-save-result",
                  requestId: message.requestId,
                  ok: true,
                } });
              } catch (error) {
                messages.emit("message", { data: {
                  type: "duskbot:phone-secret-save-result",
                  requestId: message.requestId,
                  ok: false,
                  error: error instanceof Error ? error.message : String(error),
                } });
              }
            });
          },
        },
      });
    `)}`;
    let isolatedStderr = "";
    const isolatedChild = spawn(
      process.execPath,
      ["--import", desktopPrelude, join(SERVER_DIR, "index.ts")],
      {
        cwd: ROOT,
        env: {
          ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          HOME: isolatedHome,
          USERPROFILE: isolatedHome,
          DUSK_PORT: String(isolatedPort),
          DUSK_WEBHOOK_PORT: String(isolatedPort + 1),
          DUSK_STATIC_DIR: isolatedStatic,
          FAKE_CLAUDE_MODE: "hang",
          FAKE_CLAUDE_DUMP: isolatedDump,
          DUSK_TEST_INTERNAL_CAPABILITY_KEY: TEST_CAPABILITY_KEY,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    isolatedChild.stderr!.on("data", (chunk) => (isolatedStderr += chunk));
    const isolatedApi = async (method: string, path: string, body?: unknown): Promise<{
      status: number;
      body: any;
    }> => {
      const response = await fetch(`http://127.0.0.1:${isolatedPort}${path}`, {
        method,
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    };
    const requestCredential = async (
      botId: string,
      threadId: string,
    ): Promise<{ messageId: string }> => {
      const token = await mintTestCapability(`http://127.0.0.1:${isolatedPort}`, botId, threadId);
      const response = await fetch(`http://127.0.0.1:${isolatedPort}/api/internal/request-credential`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          fromBotId: botId,
          fromThreadId: threadId,
          credentialId: "openaiImageApiKey",
          reason: "needed for this task",
        }),
      });
      expect(response.status).toBe(201);
      return response.json() as Promise<{ messageId: string }>;
    };
    const provideRequests: Array<Promise<Response>> = [];
    const earlyProvisionStatuses: number[] = [];

    try {
      await waitForIsolatedServer(isolatedChild, isolatedPort, () => isolatedStderr);
      const createBot = async () => (await isolatedApi("POST", "/api/bots", {
        modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
        requireAvailableModel: true,
      })).body.bot;
      const direct = await createBot();
      const channelOwner = await createBot();
      const channelPeer = await createBot();
      expect((await isolatedApi("PATCH", `/api/bots/${channelPeer.id}`, { chiefOfStaff: true })).status).toBe(200);
      const roomChiefToken = await mintTestCapability(`http://127.0.0.1:${isolatedPort}`, channelPeer.id, channelPeer.threadId);

      const directOriginalThread = direct.threadId as string;
      const directAlternate = await isolatedApi("POST", `/api/bots/${direct.id}/tasks`, { title: "Alternate" });
      expect(directAlternate.status).toBe(201);
      expect((await isolatedApi(
        "POST",
        `/api/bots/${direct.id}/tasks/${directOriginalThread}`,
      )).status).toBe(200);

      const group = (await isolatedApi("POST", "/api/groups", {
        name: "Credential ownership",
        memberIds: [channelOwner.id, channelPeer.id],
        setup: { bulletin: "", defaultResponder: { kind: "member", botId: channelOwner.id } },
      })).body.group;
      const groupOriginalThread = group.threadId as string;
      const groupAlternate = await isolatedApi("POST", `/api/groups/${group.id}/tasks`, { title: "Alternate" });
      expect(groupAlternate.status).toBe(201);
      expect((await isolatedApi(
        "POST",
        `/api/groups/${group.id}/tasks/${groupOriginalThread}`,
      )).status).toBe(200);

      expect((await isolatedApi(
        "POST",
        `/api/bots/${direct.id}/messages`,
        { text: "request a private key" },
      )).status).toBe(202);
      await readJsonFileWhenReady(isolatedDump);
      const directRequest = await requestCredential(direct.id, directOriginalThread);
      expect((await isolatedApi("POST", `/api/bots/${direct.id}/interrupt`, {})).status).toBe(200);
      await expect.poll(async () => {
        const state = (await isolatedApi("GET", "/api/bots?messages=0")).body;
        return state.bots.find((bot: { id: string }) => bot.id === direct.id)?.busy;
      }).toBe(false);
      expect((await isolatedApi("POST", `/api/groups/${group.id}/messages`, { text: "request a private key in the room" })).status).toBe(202);
      await expect.poll(async () => (await isolatedApi("GET", "/api/bots?messages=0")).body.groups
        .find((candidate: { id: string }) => candidate.id === group.id)?.busyBotId, { timeout: 10_000 }).toBe(channelOwner.id);
      const groupRequest = await requestCredential(channelOwner.id, groupOriginalThread);
      expect((await isolatedApi("POST", `/api/groups/${group.id}/interrupt`, {})).status).toBe(200);
      await expect.poll(async () => {
        const state = (await isolatedApi("GET", "/api/bots?messages=0")).body;
        return {
          working: state.groups.find((candidate: { id: string }) => candidate.id === group.id)?.working,
          busy: state.bots.find((bot: { id: string }) => bot.id === channelOwner.id)?.busy,
        };
      }, { timeout: 10_000 }).toEqual({ working: false, busy: false });

      const state = (await isolatedApi("GET", "/api/bots?messages=20")).body;
      const directState = state.bots.find((bot: { id: string }) => bot.id === direct.id);
      const directCard = directState.messages.find(
        (message: { id: string }) => message.id === directRequest.messageId,
      );
      const directUser = directState.messages.find(
        (message: { role: string; text?: string }) => message.role === "user" && message.text === "request a private key",
      );
      const groupCard = state.groups
        .find((candidate: { id: string }) => candidate.id === group.id).messages
        .find((message: { id: string }) => message.id === groupRequest.messageId);
      expect(directCard?.secret?.requestKey).toEqual(expect.any(String));
      expect(directUser?.id).toEqual(expect.any(String));
      expect(groupCard).toMatchObject({ from: { botId: channelOwner.id } });

      const deviceId = "paired-phone";
      const directEnvelope = await sealPhoneSecretForTest({
        version: 1,
        keyId: PHONE_SECRET_TEST_IDENTITY.keyId,
        deviceId,
        botId: direct.id,
        threadId: directOriginalThread,
        messageId: directRequest.messageId,
        target: "openaiImageApiKey",
        requestKey: directCard.secret.requestKey,
      }, "sk-test-direct");
      const groupEnvelope = await sealPhoneSecretForTest({
        version: 1,
        keyId: PHONE_SECRET_TEST_IDENTITY.keyId,
        deviceId,
        botId: channelOwner.id,
        threadId: groupOriginalThread,
        messageId: groupRequest.messageId,
        target: "openaiImageApiKey",
        requestKey: groupCard.secret.requestKey,
      }, "sk-test-channel");
      const provide = (botId: string, messageId: string, envelope: PhoneSecretContext) => fetch(
        `http://127.0.0.1:${isolatedPort}/api/bots/${botId}/secret-cards/${messageId}/provide`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-dusk-companion": "1",
            "x-dusk-companion-device": deviceId,
          },
          body: JSON.stringify(Object.fromEntries(
            Object.entries(envelope).filter(([key]) => key !== "botId" && key !== "messageId"),
          )),
        },
      );

      const raceBot = await createBot();
      const raceThread = raceBot.threadId as string;
      const supersededRequest = await requestCredential(raceBot.id, raceThread);
      const raceCard = async (messageId: string) => (await isolatedApi("GET", "/api/bots?messages=20")).body.bots
        .find((bot: { id: string }) => bot.id === raceBot.id).messages
        .find((message: { id: string }) => message.id === messageId);
      const supersededEnvelope = await sealPhoneSecretForTest({
        version: 1,
        keyId: PHONE_SECRET_TEST_IDENTITY.keyId,
        deviceId,
        botId: raceBot.id,
        threadId: raceThread,
        messageId: supersededRequest.messageId,
        target: "openaiImageApiKey",
        requestKey: (await raceCard(supersededRequest.messageId)).secret.requestKey,
      }, "sk-test-superseded");
      const supersededProvide = provide(raceBot.id, supersededRequest.messageId, supersededEnvelope);
      await expect.poll(() => readdirSync(isolatedGate).filter((name) => name.endsWith(".started")).length).toBe(1);
      const freshRequest = await requestCredential(raceBot.id, raceThread);
      writeFileSync(releaseFile, "release");
      const rejected = await supersededProvide;
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toMatchObject({ error: expect.stringMatching(/superseded by a newer one/i) });
      expect((await raceCard(supersededRequest.messageId)).secret).toMatchObject({ superseded: true });
      expect((await raceCard(supersededRequest.messageId)).secret.provided).not.toBe(true);
      const freshEnvelope = await sealPhoneSecretForTest({
        version: 1,
        keyId: PHONE_SECRET_TEST_IDENTITY.keyId,
        deviceId,
        botId: raceBot.id,
        threadId: raceThread,
        messageId: freshRequest.messageId,
        target: "openaiImageApiKey",
        requestKey: (await raceCard(freshRequest.messageId)).secret.requestKey,
      }, "sk-test-fresh-card");
      const freshProvide = await provide(raceBot.id, freshRequest.messageId, freshEnvelope);
      expect(freshProvide.status).toBe(200);
      expect(await freshProvide.json()).toEqual({ provided: true, resumed: false });

      for (const name of readdirSync(isolatedGate)) rmSync(join(isolatedGate, name));
      provideRequests.push(...[
        provide(direct.id, directRequest.messageId, directEnvelope),
        provide(channelOwner.id, groupRequest.messageId, groupEnvelope),
      ].map((request) => request.then((response) => {
        earlyProvisionStatuses.push(response.status);
        return response;
      })));
      await expect.poll(
        () => ({
          started: readdirSync(isolatedGate).filter((name) => name.endsWith(".started")).length,
          earlyProvisionStatuses,
        }),
        { timeout: 20_000 },
      ).toEqual({ started: 2, earlyProvisionStatuses: [] });

      const expectLocked = async (result: Promise<{ status: number; body: any }>) => {
        const response = await result;
        expect(response.status).toBe(409);
        expect(response.body.error).toMatch(/securely saving a credential/i);
      };
      await expectLocked(isolatedApi("POST", `/api/bots/${direct.id}/messages/${directUser.id}/edit`, {
        text: "rewind under the save",
      }));
      await expectLocked(isolatedApi("POST", `/api/bots/${direct.id}/active-branch`, {
        messageId: directRequest.messageId,
      }));
      await expectLocked(isolatedApi("POST", `/api/bots/${direct.id}/tasks`, { title: "Race" }));
      await expectLocked(isolatedApi(
        "POST",
        `/api/bots/${direct.id}/tasks/${directAlternate.body.task.threadId}`,
      ));
      await expectLocked(isolatedApi("DELETE", `/api/bots/${direct.id}/tasks/${directOriginalThread}`));
      await expectLocked(isolatedApi("DELETE", `/api/bots/${direct.id}`));

      await expectLocked(isolatedApi("POST", `/api/groups/${group.id}/tasks`, { title: "Race" }));
      await expectLocked(isolatedApi(
        "POST",
        `/api/groups/${group.id}/tasks/${groupAlternate.body.task.threadId}`,
      ));
      await expectLocked(isolatedApi("DELETE", `/api/groups/${group.id}/tasks/${groupOriginalThread}`));
      await expectLocked(isolatedApi("PATCH", `/api/groups/${group.id}`, {
        memberIds: [channelPeer.id],
      }));
      const chiefRosterChange = await chiefRoomRequest(`http://127.0.0.1:${isolatedPort}`, roomChiefToken, "manage-room", {
        roomId: group.id, action: "set_members", memberIds: [channelOwner.id, channelPeer.id],
      });
      expect(chiefRosterChange.status).toBe(409);
      expect(chiefRosterChange.body.error).toMatch(/securely saving a credential/i);
      await expectLocked(isolatedApi("DELETE", `/api/groups/${group.id}`));
      await expectLocked(isolatedApi("DELETE", `/api/bots/${channelOwner.id}`));
      await expectLocked(isolatedApi("DELETE", `/api/bots/${channelPeer.id}`));

      writeFileSync(releaseFile, "release");
      const completed = await Promise.all(provideRequests);
      for (const response of completed) expect(response.status).toBe(200);
      expect(await completed[0]!.json()).toEqual({ provided: true, resumed: false });
      expect(await completed[1]!.json()).toEqual({ provided: true, resumed: false });

      const exactRetry = await provide(direct.id, directRequest.messageId, directEnvelope);
      expect(exactRetry.status).toBe(200);
      expect(await exactRetry.json()).toEqual({ provided: true, resumed: false });
      const replacementEnvelope = await sealPhoneSecretForTest({
        version: 1,
        keyId: PHONE_SECRET_TEST_IDENTITY.keyId,
        deviceId,
        botId: direct.id,
        threadId: directOriginalThread,
        messageId: directRequest.messageId,
        target: "openaiImageApiKey",
        requestKey: directCard.secret.requestKey,
      }, "sk-test-replacement");
      const replacement = await provide(direct.id, directRequest.messageId, replacementEnvelope);
      expect(replacement.status).toBe(409);
      expect(await replacement.json()).toMatchObject({ error: expect.stringMatching(/already completed/i) });
    } finally {
      writeFileSync(releaseFile, "release");
      await Promise.allSettled(provideRequests);
      await waitForExit(isolatedChild, { signal: "SIGTERM" });
      await removeTempDir(isolatedHome);
    }
    expectStoppedTestServerCleanly(isolatedChild, isolatedStderr);
  }, 45_000);

  it("reconciles a committed crash-stale bot reference before ACK and profile-id reuse", async () => {
    const isolatedHome = mkdtempSync(join(tmpdir(), "dusk-browser-cleanup-restart-"));
    const isolatedData = join(isolatedHome, ".duskbot");
    const isolatedStatic = join(isolatedHome, "static");
    const isolatedPort = await freePortBlock([0, 1]);
    mkdirSync(join(isolatedStatic, "assets"), { recursive: true });
    mkdirSync(isolatedData, { recursive: true });
    writeFileSync(join(isolatedStatic, "index.html"), "<!doctype html><title>Cleanup restart test</title>");
    writeFileSync(join(isolatedStatic, "assets", "smoke.css"), "body{}");
    writeFileSync(join(isolatedData, "config.json"), JSON.stringify({
      instances: {
        claude: { driver: "claudeAgent", displayName: "Fixture Claude", config: { cli: FAKE_CLAUDE_CLI } },
      },
      browserProfiles: [],
    }));
    writeFileSync(join(isolatedData, "bots.json"), JSON.stringify([{
      id: "crash-bot",
      threadId: "crash-thread",
      name: "Crash bot",
      title: "",
      description: "",
      notifications: true,
      color: "blue",
      unread: false,
      modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
      resumeCursors: {},
      createdAt: 1,
      browserProfile: "client",
    }]));
    writeFileSync(join(isolatedData, "browser-cleanups.json"), JSON.stringify([{
      requestId: "00000000-0000-4000-8000-000000000001",
      kind: "profile",
      id: "client",
      partitionId: "Client",
      phase: "committed",
    }]));

    const ackDesktopPrelude = `data:text/javascript,${encodeURIComponent(`
      const { EventEmitter } = await import("node:events");
      const messages = new EventEmitter();
      Object.defineProperty(process, "parentPort", {
        value: {
          on(event, callback) { messages.on(event, callback); },
          postMessage(message) {
            if (message?.requestId && /browser-(?:bot|profile)-deleted/.test(message.type ?? "")) {
              queueMicrotask(() => messages.emit("message", { data: {
                type: "duskbot:browser-lifecycle-result",
                requestId: message.requestId,
                ok: true,
              } }));
            }
          },
        },
      });
    `)}`;
    let isolatedStderr = "";
    const isolatedChild = spawn(
      process.execPath,
      ["--import", ackDesktopPrelude, join(SERVER_DIR, "index.ts")],
      {
        cwd: ROOT,
        env: {
          ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          HOME: isolatedHome,
          USERPROFILE: isolatedHome,
          DUSK_PORT: String(isolatedPort),
          DUSK_WEBHOOK_PORT: String(isolatedPort + 1),
          DUSK_STATIC_DIR: isolatedStatic,

          DUSK_AGENT_BROWSER_PATH: join(isolatedHome, "missing-agent-browser"),
          FAKE_CLAUDE_MODE: "hang",
          FAKE_CLAUDE_DUMP: join(isolatedHome, "fake-claude-dump.json"),
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    isolatedChild.stderr!.on("data", (chunk) => (isolatedStderr += chunk));
    const isolatedApi = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
      const response = await fetch(`http://127.0.0.1:${isolatedPort}${path}`, {
        method,
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    };

    try {
      await waitForIsolatedServer(isolatedChild, isolatedPort, () => isolatedStderr);
      await expect.poll(() => JSON.parse(
        readFileSync(join(isolatedData, "browser-cleanups.json"), "utf8"),
      ), { timeout: 5_000 }).toEqual([]);

      const beforeReuse = await isolatedApi("GET", "/api/bots?messages=0");
      expect(beforeReuse.body.bots.find((bot: { id: string }) => bot.id === "crash-bot"))
        .not.toHaveProperty("browserProfile");
      expect((await isolatedApi("PATCH", "/api/config", {
        browserProfiles: [{ id: "client", name: "A different account" }],
      })).status).toBe(200);
      const afterReuse = await isolatedApi("GET", "/api/bots?messages=0");
      expect(afterReuse.body.bots.find((bot: { id: string }) => bot.id === "crash-bot"))
        .not.toHaveProperty("browserProfile");
    } finally {
      await waitForExit(isolatedChild, { signal: "SIGTERM" });
      await removeTempDir(isolatedHome);
    }
    expectStoppedTestServerCleanly(isolatedChild, isolatedStderr);
  }, 30_000);

});
