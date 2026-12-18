// A person writes to a bot that is stuck in a long tool call (a CI poll): the fake Claude CLI's scripted Bash call holds
// until it is stopped, so the steered message is never read. With the wait set to 1.5 s, the server stops that turn and
// the bot answers in a new turn that leads with the person's words and says what was stopped.
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlDusk, type VerificationServer } from "../scripts/control-dusk.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

const POLL = { name: "Bash", input: { command: "gh run view 42; sleep 30" }, hold: true };
const QUESTION = "Is the PR up yet?";
const ANSWER = "Yes: PR #42 is up. CI is still running, and I will tell you when it is done.";
const STOPPED = /^Stopped a step that had run for \d+ s, to answer you first$/;

type Message = { role: string; kind: string; text?: string; tool?: { name?: string; ok?: boolean } };

async function withBot(env: Record<string, string>, run: (chat: {
  fixture: VerificationServer;
  botId: string;
  threadId: string;
  send(text: string): Promise<{ status: number; body: any }>;
  transcript(): Promise<Message[]>;
  busy(): Promise<boolean>;
  subagents(): Promise<Array<{ title: string; subagent?: { status: string } }>>;
}) => Promise<void>) {
  const owner = randomBytes(32).toString("base64url");
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init = {}) => realFetch(input, { ...init,
    headers: { ...Object.fromEntries(new Headers(init.headers)), "x-dusk-desktop-owner": owner } });
  const fixture = await launchVerificationServer({ ...process.env, DUSK_TEST_DESKTOP_OWNER_TOKEN: owner, DUSK_PERSON_FIRST_MS: "1500", ...env });
  try {
    const api = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(fixture.info.url + path, { method, headers: { "content-type": "application/json", origin: fixture.info.url },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any };
    };
    const bot = ((await runControlDusk(["new-bot", "--name", "Scout", "--url", fixture.info.url])) as { bot: { id: string; activeTaskId: string } }).bot;
    const threadId = bot.activeTaskId;
    const bots = async () => (await api("GET", "/api/bots?messages=0")).body.bots.find((entry: { id: string }) => entry.id === bot.id);
    await run({
      fixture, botId: bot.id, threadId,
      send: (text) => api("POST", `/api/bots/${bot.id}/messages`, { text, threadId }),
      transcript: async () => (await api("GET", `/api/threads/${threadId}/messages?limit=100`)).body.messages,
      busy: async () => (await bots())?.busy === true,
      subagents: async () => (await bots()).tasks.filter((task: { parent?: { threadId: string } }) => task.parent?.threadId === threadId),
    });
  } finally {
    globalThis.fetch = realFetch;
    await fixture.close();
  }
}

it("stops a turn that keeps the person's message unread in a long tool call, and answers it next", async () => {
  const folder = mkdtempSync(join(tmpdir(), "dusk-person-first-"));
  const calls = join(folder, "calls.json"), markers = join(folder, "markers.json");
  writeFileSync(markers, JSON.stringify({ [QUESTION]: ANSWER }));
  try {
    await withBot({ FAKE_CLAUDE_TOOL_CALLS_FILE: calls, FAKE_CLAUDE_MARKER_REPLIES: markers }, async ({ fixture, send, transcript, busy }) => {
      writeFileSync(calls, JSON.stringify([POLL]));
      expect((await send("Open the PR and watch CI")).status).toBe(202);
      await expect.poll(async () => (await transcript()).some((message) => message.kind === "activity" && JSON.stringify(message.tool ?? {}).includes("gh run view 42")),
        { timeout: hostTimeout(20_000) }).toBe(true);
      rmSync(calls, { force: true });

      const sent = await send(QUESTION);
      expect(sent.status).toBe(202);
      expect(sent.body.steered).toBe(true);

      await expect.poll(async () => (await transcript()).some((message) => message.role === "bot" && message.kind === "text" && message.text === ANSWER),
        { timeout: hostTimeout(30_000) }).toBe(true);
      await expect.poll(busy, { timeout: hostTimeout(15_000) }).toBe(false);
      const rows = await transcript();
      const asked = rows.filter((message) => message.role === "user" && message.text === QUESTION);
      expect(asked, "the person's message stays one row").toHaveLength(1);
      const stopped = rows.findIndex((message) => message.kind === "activity" && STOPPED.test(message.tool?.name ?? ""));
      const answered = rows.findIndex((message) => message.role === "bot" && message.text === ANSWER);
      expect(rows.indexOf(asked[0]!)).toBeLessThan(stopped);
      expect(stopped).toBeLessThan(answered);
      const content = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")).prompt?.message?.content;
      const prompt = typeof content === "string" ? content : (content as Array<{ text?: string }>).map((block) => block.text ?? "").join("\n");
      expect(prompt).toContain(QUESTION);
      expect(prompt).toContain('[dusk bot: your step "Bash: gh run view 42; sleep 30" had run for');
    });
  } finally {
    await removeTempDir(folder);
  }
}, hostTimeout(90_000));

const fromSubagent = (role: "assistant" | "user", content: unknown[]) =>
  ({ frame: { type: role, parent_tool_use_id: "toolu_research", message: { role, content } } });
const RESEARCH = [
  { frame: { type: "assistant", message: { id: "m-research", role: "assistant", content: [{ type: "tool_use", id: "toolu_research", name: "Agent",
    input: { description: "Research prices", subagent_type: "general-purpose", prompt: "Compare the three price lists." } }] } } },
  fromSubagent("assistant", [{ type: "tool_use", id: "toolu_fetch", name: "Bash", input: { command: "curl -s https://example.test/prices" } }]),
  { waitMs: 6_000 },
  fromSubagent("user", [{ type: "tool_result", tool_use_id: "toolu_fetch", content: "three lists" }]),
  fromSubagent("assistant", [{ type: "text", text: "Research report: the second list is cheapest." }]),
  { frame: { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_research", content: [{ type: "text", text: "The second list is cheapest." }] }] } } },
  { ifSteered: ANSWER },
];

it("lets a subagent that works past the wait finish, and answers the person's message in the same turn", async () => {
  await withBot({ FAKE_CLAUDE_SCRIPT: JSON.stringify(RESEARCH) }, async ({ send, transcript, busy, subagents }) => {
    expect((await send("Research the price lists")).status).toBe(202);
    await expect.poll(async () => (await subagents()).length, { timeout: hostTimeout(20_000) }).toBe(1);

    const sent = await send(QUESTION);
    expect(sent.status).toBe(202);
    expect(sent.body.steered).toBe(true);

    await expect.poll(busy, { timeout: hostTimeout(30_000) }).toBe(false);
    const all = await transcript();
    const rows = all.slice(all.findIndex((message) => message.role === "user"));
    expect(rows.filter((message) => message.kind === "activity" && STOPPED.test(message.tool?.name ?? ""))).toEqual([]);
    expect((await subagents()).map(({ title, subagent }) => ({ title, subagent }))).toEqual([{ title: "Research prices", subagent: { status: "done" } }]);
    expect(rows.filter((message) => message.role === "bot" && message.kind === "text").map((message) => message.text)).toEqual([ANSWER]);
  });
}, hostTimeout(90_000));
