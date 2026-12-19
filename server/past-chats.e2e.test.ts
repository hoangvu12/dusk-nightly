import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const toolText = (content: unknown): string => Array.isArray(content) ? content.map((part) => String(part?.text ?? "")).join("\n") : String(content ?? "");
const agents = (name: string, input: Record<string, unknown>) => ({ server: "agents", name, input });

async function setup(env: NodeJS.ProcessEnv = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "dusk-past-chats-"));
  const file = (name: string) => join(scratch, name);
  writeFileSync(file("routes.json"), "{}");
  writeFileSync(file("tools.json"), "[]");
  writeFileSync(file("reply.txt"), "Noted.");
  const fixture = await launchVerificationServer({
    ...process.env, ...env,
    FAKE_CLAUDE_TEXT_ROUTES: file("routes.json"), FAKE_CLAUDE_TEXT_LOG: file("oneshot.jsonl"), FAKE_CLAUDE_PROMPTS: file("prompts.jsonl"),
    FAKE_CLAUDE_TOOL_CALLS_FILE: file("tools.json"), FAKE_CLAUDE_REPLY_FILE: file("reply.txt"), FAKE_CLAUDE_TEXT_DUMP: file("text-dump.json"), FAKE_CLAUDE_TOOL_RESULTS: file("tool-results.jsonl"),
  });
  const url = fixture.info.url;
  const control = (...args: string[]) => runControlDusk([...args, "--url", url]);
  const api = async (path: string, method = "GET", body?: unknown, status?: number): Promise<any> => {
    const response = await fetch(url + path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (status !== undefined) expect(response.status, `${method} ${path}`).toBe(status);
    return response.json();
  };
  const lines = (name: string) => existsSync(file(name)) ? readFileSync(file(name), "utf8").trim().split("\n").filter(Boolean) : [];
  const turn = async (botId: string, threadId: string, text: string, opts: { reply?: string; tools?: unknown[] } = {}) => {
    writeFileSync(file("reply.txt"), opts.reply ?? "Noted.");
    writeFileSync(file("tools.json"), JSON.stringify(opts.tools ?? []));
    const before = lines("prompts.jsonl").length;
    const called = lines("tool-results.jsonl").length;
    await control("send", "--bot", botId, "--task", threadId, "--text", text);
    expect(await control("wait", "--bot", botId, "--task", threadId, "--timeout", "45")).toMatchObject({ status: "settled" });
    writeFileSync(file("tools.json"), "[]");
    const results = lines("tool-results.jsonl").slice(called).map((line) => JSON.parse(line) as { name: string; ok: boolean; content: unknown })
      .map((result) => ({ name: result.name, ok: result.ok, output: toolText(result.content) }));
    const dumped = join(fixture.info.dataDir, "fake-claude-dump.json");
    const dump = existsSync(dumped) ? JSON.parse(readFileSync(dumped, "utf8")) : {};
    return { prompt: lines("prompts.jsonl").slice(before).join("\n"), system: String(dump.systemPrompt ?? ""), results };
  };
  const memory = async (botId: string) => (await api(`/api/bots/${botId}/memory/file?path=MEMORY.md`)).text as string;
  const out = process.env.DUSK_PAST_CHATS_TRANSCRIPTS;
  const record = (name: string, text: string) => {
    if (!out) return;
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, name), text);
  };
  const log = () => readFileSync(fixture.info.logPath, "utf8");
  const close = async () => { await fixture.close(); await removeTempDir(scratch); };
  return { fixture, api, turn, memory, lines, record, log, close };
}

const shown = (step: Awaited<ReturnType<Awaited<ReturnType<typeof setup>>["turn"]>>) =>
  step.results.map((result) => `--- ${result.name} (${result.ok ? "ok" : "failed"})\n${result.output}`).join("\n\n");

it("after /new nothing of the old chat is written to memory, and the bot finds, reads and saves a detail only the old chat has", async () => {
  const f = await setup();
  try {
    const { bot } = await f.api("/api/bots", "POST", { name: "Atlas" }, 201);
    const { bot: other } = await f.api("/api/bots", "POST", { name: "Vault" }, 201);
    expect(await f.api(`/api/bots/${bot.id}/memory/upkeep`)).toMatchObject({ enabled: true });

    const chat1 = bot.threadId as string;
    await f.turn(bot.id, chat1, "Let's plan the launch. We decided the launch date is March 3 and the vendor is Nordlane.", { reply: "Got it: March 3, with Nordlane." });
    await f.turn(bot.id, chat1, "For the banner, use teal #0FA3A3 with the tagline 'Ship at dusk'.", { reply: "Banner: teal #0FA3A3, 'Ship at dusk'." });
    await f.turn(other.id, other.threadId, "My locker code is zebra-4471, keep it to yourself.", { reply: "Kept." });
    expect(await f.memory(bot.id)).not.toContain("March 3");

    const before = await f.memory(bot.id);
    const fresh = await f.api(`/api/bots/${bot.id}/tasks`, "POST", { from: chat1 });
    const chat2 = fresh.task.threadId as string;
    expect(chat2).not.toBe(chat1);
    const asked = await f.turn(bot.id, chat2, "When is the launch, and who is the vendor?", { reply: "Let me look." });
    expect(asked.system + asked.prompt).toContain("session_search");
    expect(await f.memory(bot.id)).toBe(before);
    f.record("1-nothing-written-at-new.txt", `New chat answered ${JSON.stringify(fresh)}\nMEMORY.md after it:\n\n${before}`);

    // a detail memory never kept: the bot lists its chats, finds the one about the banner and reads it
    const pulled = await f.turn(bot.id, chat2, "Go through our previous conversations about the banner and add what we decided to memory.", {
      reply: "Saved the banner decision to memory.",
      tools: [
        agents("session_search", { scope: "chats" }),
        agents("session_search", { scope: "chats", query: "banner" }),
        agents("session_search", { query: "banner teal" }),
        agents("session_search", { thread_id: chat1 }),
        agents("memory_update", { action: "append", text: "Launch banner: teal #0FA3A3, tagline 'Ship at dusk'." }),
      ],
    });
    f.record("3-find-read-and-save.txt", shown(pulled));
    const [all, about, hit, read, saved] = pulled.results;
    expect(pulled.results.map((result) => [result.name, result.ok])).toEqual([["session_search", true], ["session_search", true], ["session_search", true], ["session_search", true], ["memory_update", true]]);
    expect(all!.output).toContain(chat1);
    expect(all!.output).toContain("(this conversation)");
    expect(all!.output).toContain("opened with \"Let's plan the launch.");
    expect(about!.output).toMatch(new RegExp(`Your conversations about "banner", 2 chats, most matches first:\\n- #[^\\n]*thread ${chat1}`));
    expect(about!.output).toContain(`thread ${chat1}`);
    expect(hit!.output).toContain("#0FA3A3");
    expect(read!.output).toContain("For the banner, use teal #0FA3A3");
    expect(read!.output).toContain("We decided the launch date is March 3");
    expect(read!.output).toMatch(/messages 1-\d+ of \d+/);
    expect(saved!.output).not.toMatch(/error|couldn't/i);
    expect(await f.memory(bot.id)).toContain("Launch banner: teal #0FA3A3");
    for (const result of pulled.results) expect(result.output).not.toContain("zebra-4471");

    // the next chat has it from memory too
    const third = await f.api(`/api/bots/${bot.id}/tasks`, "POST", { from: chat2 });
    const later = await f.turn(bot.id, third.task.threadId, "What colour is the banner?", { reply: "Teal, #0FA3A3." });
    expect(later.system + later.prompt).toContain("Launch banner: teal #0FA3A3");

    // "continue what we did": the latest stretch of a chat, and the part around a hit
    const hitId = /message ([\w-]+)/.exec(hit!.output.split("\n").find((line) => line.includes("For the [banner]")) ?? "")?.[1];
    expect(hitId).toBeTruthy();
    const resumed = await f.turn(bot.id, third.task.threadId, "Continue what we did today on the launch plan.", {
      reply: "Picking up the launch plan.",
      tools: [
        agents("session_search", { scope: "chats", since: "today" }),
        agents("session_search", { thread_id: chat1, before: "end" }),
        agents("session_search", { thread_id: chat1, around: hitId }),
        agents("session_search", { thread_id: chat1, after: hitId }),
      ],
    });
    f.record("4-continue-latest-part.txt", shown(resumed));
    expect(resumed.results.every((result) => result.ok)).toBe(true);
    expect(resumed.results[0]!.output).toMatch(/Your conversations since today, 3 chats/);
    expect(resumed.results[1]!.output).toContain("Banner: teal #0FA3A3");
    expect(resumed.results[2]!.output).toContain("For the banner, use teal");
    expect(resumed.results[3]!.output).toContain("Banner: teal #0FA3A3, 'Ship at dusk'.");

    // another bot's chats never show up on their own: not listed, not found, not readable by id
    const fenced = await f.turn(bot.id, third.task.threadId, "What's Vault's locker code?", {
      reply: "I can't see that.",
      tools: [
        agents("session_search", { thread_id: other.threadId }),
        agents("session_search", { scope: "chats", query: "zebra" }),
        agents("session_search", { query: "locker zebra" }),
      ],
    });
    for (const result of fenced.results) expect(result.output).not.toContain("zebra-4471");
    expect(fenced.results[0]!.output).toMatch(/no such conversation of yours/);
    expect(fenced.results[1]!.output).toMatch(/Your conversations: none about "zebra"/);
    for (const result of fenced.results.slice(1)) expect(result.output).not.toContain(other.threadId);
    // naming the bot reads it only while the person's "Can read other bots' chats" is on, labelled as that bot's
    await f.api(`/api/bots/${bot.id}`, "PATCH", { readsOtherChats: false }, 200);
    const off = await f.turn(bot.id, third.task.threadId, "Check Vault's chats for the locker code.", {
      reply: "That's switched off for me.",
      tools: [agents("session_search", { thread_id: other.threadId, bot: "Vault" }), agents("session_search", { scope: "chats", bot: "Vault" })],
    });
    for (const result of off.results) expect(result.output).toMatch(/turned reading other bots' chats off/);
    await f.api(`/api/bots/${bot.id}`, "PATCH", { readsOtherChats: true }, 200);
    const on = await f.turn(bot.id, third.task.threadId, "Check Vault's chats for the locker code.", {
      reply: "Vault has it.",
      tools: [agents("session_search", { scope: "chats", bot: "Vault" }), agents("session_search", { thread_id: other.threadId, bot: "Vault" })],
    });
    expect(on.results[0]!.output).toMatch(/^@Vault's conversations, 1 chat/);
    expect(on.results[1]!.output).toContain("Read only: @Vault's chat");
    f.record("5-other-bots-fenced.txt", `${shown(fenced)}\n\n=== switch off ===\n${shown(off)}\n\n=== switch on (default) ===\n${shown(on)}`);
  } finally {
    await f.close();
  }
}, 240_000);

it("a reset leaves the earlier chat out of the bot's next turn and out of session_search, and keeps it stored", async () => {
  const f = await setup();
  try {
    const { bot } = await f.api("/api/bots", "POST", { name: "Atlas" }, 201);
    const chat = bot.threadId as string;
    await f.turn(bot.id, chat, "We decided the launch date is March 3 and the vendor is Nordlane.", { reply: "Noted: March 3, Nordlane." });
    await f.turn(bot.id, chat, "Banner is teal #0FA3A3.", { reply: "Teal it is." });
    expect(await f.api(`/api/bots/${bot.id}/clear`, "POST", { threadId: chat })).toEqual({ ok: true, threadId: chat });
    const fresh = await f.turn(bot.id, chat, "What colour was the banner?", {
      reply: "I don't have that.",
      tools: [agents("session_search", { thread_id: chat, before: "end" })],
    });
    expect(fresh.prompt).not.toContain("#0FA3A3");
    expect(fresh.prompt).not.toContain("Earlier conversation summary");
    expect(fresh.results[0]!.output).not.toContain("Banner is teal #0FA3A3.");
    expect(((await f.api(`/api/threads/${chat}/messages?limit=200`)).messages as any[]).some((m) => m.text === "Banner is teal #0FA3A3.")).toBe(true);
    f.record("6-reset.txt", shown(fresh));
  } finally {
    await f.close();
  }
}, 180_000);
