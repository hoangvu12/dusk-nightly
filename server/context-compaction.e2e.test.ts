import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";
import { request } from "../scripts/mcp-server.ts";

async function fixture(test: (f: Awaited<ReturnType<typeof setup>> & { contextState: string }) => Promise<void>, fakeEnv: NodeJS.ProcessEnv = {}) {
  const contextState = mkdtempSync(join(tmpdir(), "dusk-context-"));
  const f = await setup({ FAKE_CLAUDE_CONTEXT_STATE: contextState, ...fakeEnv });
  try { await test({ ...f, contextState }); } finally {
    await f.session.close();
    rmSync(contextState, { recursive: true, force: true });
  }
}

async function setup(fakeEnv: NodeJS.ProcessEnv) {
  const session = await launchVerificationServer({ ...process.env, ...fakeEnv, FAKE_CLAUDE_VERSION: "2.1.270" });
  try {
    const api = async (path: string, body?: unknown, method = "POST") =>
      await request(path, body === undefined ? {} : { method, body: JSON.stringify(body) }, session.info.url) as any;
    const cli = async (...args: string[]) => await runControlDusk(args, { env: { DUSK_URL: session.info.url } }) as any;
    const bot = (await cli("new-bot", "--name", "Context probe")).bot;
    const thread = bot.activeTaskId as string;
    const messages = async () => (await api(`/api/threads/${thread}/messages?limit=200`)).messages as any[];
    const send = async (text: string) => {
      await cli("send", "--bot", bot.id, "--task", thread, "--text", text);
      expect((await cli("wait", "--bot", bot.id, "--task", thread, "--timeout", "60")).status).toBe("settled");
    };
    const lastTurn = () => {
      const dump = JSON.parse(readFileSync(session.fixtureDumpPath, "utf8")) as { argv: string[]; env: Record<string, string>; prompt: unknown };
      return { ...dump, prompt: JSON.stringify(dump.prompt) };
    };
    return { session, api, cli, bot, thread, messages, send, lastTurn };
  } catch (error) {
    await session.close();
    throw error;
  }
}

const ASKS = ["FIRST count the orders for depot Utrecht", "SECOND and the refunds", "THIRD correction: only last week", "FOURTH sum them for the weekly report"];

it("sends every message while they fit, then folds once when the model refuses the chat as too long and answers the same message", () => fixture(async f => {
  for (const text of ASKS.slice(0, 3)) await f.send(text);
  expect(f.lastTurn().env.DISABLE_AUTO_COMPACT).toBe("1");
  expect((await f.messages()).filter(m => m.kind === "compaction")).toHaveLength(0);

  await f.send(ASKS[3]!);
  const after = await f.messages();
  const records = after.filter(m => m.kind === "compaction");
  expect(records).toHaveLength(1);
  expect(records[0].compaction.by).toBe("harness");
  expect(records[0].compaction.summary).not.toContain("FOURTH");
  expect(after.filter(m => m.role === "user" && m.text === ASKS[3])).toHaveLength(1);
  expect(after.slice(after.findIndex(m => m.text === ASKS[3])).some(m => m.role === "bot" && m.kind === "text")).toBe(true);
  expect(after.some(m => m.kind === "activity" && m.tool?.ok === false)).toBe(false);
  const retried = f.lastTurn();
  expect(retried.argv).not.toContain("--resume");
  expect(retried.prompt).toContain("Earlier conversation summary");
  expect(retried.prompt).toContain(ASKS[3]);

  const archive = /^- (\/\S+\.md): (\d+) tool results?/m.exec(records[0].compaction.summary);
  expect(archive?.[1]).toContain(join("task-workspaces", f.bot.id, f.thread, "context-archive"));
  expect(readFileSync(archive![1]!, "utf8")).toContain("ORDERS=1284");
}, {
  FAKE_CLAUDE_CONTEXT_GROWTH: "10000:50000",
  FAKE_CLAUDE_AUTOCOMPACT_AT: "120000",
  FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{ name: "Bash", input: { command: "echo ORDERS=1284" }, ok: true }]),
}), 120_000);

it("a reset sends the bot nothing from before it, keeps every message stored, and only acts on the bot's own chat", () => fixture(async f => {
  await f.send("OLDER_REQUEST use port 9000");
  const sibling = (await f.cli("new-bot", "--name", "Separate context")).bot;
  await expect(f.api(`/api/bots/${sibling.id}/clear`, { threadId: f.thread })).rejects.toThrow(/no such task/);
  expect(await f.api(`/api/bots/${f.bot.id}/clear`, { threadId: f.thread })).toEqual({ ok: true, threadId: f.thread });
  expect(await f.api(`/api/bots/${f.bot.id}/clear`, { threadId: f.thread })).toEqual({ ok: true, threadId: f.thread });
  const stored = await f.messages();
  expect(stored.filter(m => m.kind === "compaction").map(m => m.compaction)).toEqual([expect.objectContaining({ by: "person", cleared: true })]);
  expect(stored.some(m => m.text === "OLDER_REQUEST use port 9000")).toBe(true);

  await f.send("What port did we settle on?");
  const next = f.lastTurn();
  expect(next.argv).not.toContain("--resume");
  expect(next.prompt).not.toContain("OLDER_REQUEST");
  expect(next.prompt).not.toContain("Earlier conversation summary");
}), 90_000);

it("runs a room turn the model refuses as too long once more on a fresh session, and the room gets its reply", () => fixture(async f => {
  const room = (await f.cli("new-channel", "--name", "Edit bay", "--members", f.bot.id)).channel as { id: string; activeTaskId: string };
  for (const text of ["Cut the intro.", "Trim the middle.", "Tighten the outro."]) {
    await f.cli("send-channel", "--channel", room.id, "--text", `@Context probe ${text}`);
    expect((await f.cli("wait", "--channel", room.id, "--timeout", "60")).status).toBe("settled");
  }
  const messages = (await f.api(`/api/threads/${room.activeTaskId}/messages?limit=200`)).messages as any[];
  expect(messages.filter(m => m.role === "bot" && m.kind === "text" && m.from?.botId === f.bot.id)).toHaveLength(3);
  expect(messages.some(m => m.kind === "activity" && m.tool?.ok === false)).toBe(false);
  expect(messages.some(m => m.kind === "compaction")).toBe(false);
  expect(readdirSync(f.contextState)).toHaveLength(2);
}, { FAKE_CLAUDE_CONTEXT_GROWTH: "10000:50000", FAKE_CLAUDE_AUTOCOMPACT_AT: "100000" }), 120_000);
