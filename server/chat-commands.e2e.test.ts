import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";
import { request } from "../scripts/mcp-server.ts";

async function setup(env: NodeJS.ProcessEnv) {
  const session = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_VERSION: "2.1.270", ...env }, undefined, undefined, undefined, { scripted: true });
  const api = async (path: string, body?: unknown) =>
    await request(path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, session.info.url) as any;
  const cli = async (...args: string[]) => await runControlDusk(args, { env: { DUSK_URL: session.info.url } }) as any;
  const bot = (await cli("new-bot", "--name", "Ledger")).bot;
  const plan = join(session.info.dataDir, "room-plan.json");
  writeFileSync(plan, JSON.stringify({ [bot.id]: { reply: "Noted." } }));
  const messages = async (threadId: string) => (await api(`/api/threads/${threadId}/messages`)).messages as any[];
  const send = async (threadId: string, text: string) => {
    await cli("send", "--bot", bot.id, "--task", threadId, "--text", text);
    expect((await cli("wait", "--bot", bot.id, "--task", threadId, "--timeout", "30")).status).toBe("settled");
  };
  const turns = () => existsSync(`${plan}.evidence.jsonl`) ? readFileSync(`${plan}.evidence.jsonl`, "utf8")
    .trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  return { session, api, cli, bot, messages, send, turns };
}

it("a typed /reset, /new or /clear resets nothing until confirmed, and /compact reaches the bot as words", async () => {
  const f = await setup({});
  try {
    const thread = f.bot.activeTaskId;
    await f.send(thread, "The vendor contact is Tomasz, tomasz@nordlane.io");
    const before = await f.messages(thread);
    const turnsBefore = f.turns().length;
    for (const text of ["/reset", "/new", "/clear"]) {
      await expect(f.api(`/api/bots/${f.bot.id}/messages`, { threadId: thread, text, sendId: randomUUID() })).rejects.toThrow(/confirmed in the app first/);
    }
    expect(await f.messages(thread)).toEqual(before);
    expect(f.turns()).toHaveLength(turnsBefore);

    await f.send(thread, "/compact");
    expect(f.turns()).toHaveLength(turnsBefore + 1);
    expect((await f.messages(thread)).filter((m) => m.role === "user").map((m) => m.text)).toEqual(["The vendor contact is Tomasz, tomasz@nordlane.io", "/compact"]);
    expect((await f.messages(thread)).some((m) => m.kind === "compaction")).toBe(false);
  } finally { await f.session.close(); }
}, 120_000);

it("New chat from /new in the app opens with the bot's greeting and keeps a chat nothing was said in", async () => {
  const textLog = join(tmpdir(), `dusk-greeting-${randomUUID()}.jsonl`);
  writeFileSync(textLog, "");
  const f = await setup({ FAKE_CLAUDE_TEXT_LOG: textLog });
  try {
    const thread = f.bot.activeTaskId;
    await f.send(thread, "First thing: my locker code is 4471");
    // the app's /new: a new chat made from this one
    const made = await f.api(`/api/bots/${f.bot.id}/tasks`, { from: thread });
    await expect.poll(async () => (await f.messages(made.task.threadId)).map((m) => [m.role, m.kind]), { timeout: 15_000 }).toEqual([["bot", "text"]]);
    // a bot with no notes about the person greets with the plain line; nothing from the chat it left comes along
    const firstGreeting = (await f.messages(made.task.threadId))[0];
    expect(firstGreeting).toMatchObject({ newChatGreeting: true, text: "Fresh start. What are we working on?" });
    // /new again from that empty chat keeps it rather than opening and archiving another
    const kept = await f.api(`/api/bots/${f.bot.id}/tasks`, { from: made.task.threadId });
    expect(kept).toMatchObject({ kept: true, task: { threadId: made.task.threadId } });
    expect(kept.bot.threadId).toBe(made.task.threadId);
    const listed = (await f.api("/api/bots?messages=0")).bots.find((b: any) => b.id === f.bot.id).tasks;
    expect(listed.filter((task: any) => task.archivedAt === undefined)).toHaveLength(2);
    await f.send(made.task.threadId, "Next up: the garden watering schedule");
    const again = await f.api(`/api/bots/${f.bot.id}/tasks`, { from: made.task.threadId });
    await expect.poll(() => f.messages(again.task.threadId), { timeout: 15_000 }).toMatchObject([
      { newChatGreeting: true, text: "Fresh start. What are we working on?" },
    ]);
    expect(readFileSync(textLog, "utf8")).not.toContain("opened a fresh chat with you");
    // New chat from the switcher greets too; an API caller that does not ask gets none
    expect(await f.messages((await f.api(`/api/bots/${f.bot.id}/tasks`, { title: "From Slack" })).task.threadId)).toEqual([]);
    const plain = await f.api(`/api/bots/${f.bot.id}/tasks`, { greet: true });
    await expect.poll(async () => (await f.messages(plain.task.threadId)).length, { timeout: 15_000 }).toBe(1);

  } finally { await f.session.close(); }
}, 120_000);
