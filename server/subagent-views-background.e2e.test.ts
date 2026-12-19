import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchVerificationServer, runControlDusk, type VerificationServer } from "../scripts/control-dusk.ts";

type Task = { threadId: string; title: string; parent?: { threadId: string }; subagent?: { status: string } };
type Message = { role: string; kind: string; text?: string; tool?: { name: string; ok?: boolean; output?: string } };

const PROMPT = "Run `echo gamma` and report its output.";
const fromSubagent = (role: "assistant" | "user", content: unknown[]) =>
  ({ frame: { type: role, parent_tool_use_id: "toolu_gamma", message: { role, content } } });

const SCRIPT = [
  { frame: { type: "assistant", message: { id: "m-1", role: "assistant", content: [
    { type: "tool_use", id: "toolu_gamma", name: "Agent", input: { description: "Check gamma", subagent_type: "general-purpose", prompt: PROMPT } },
  ] } } },
  { frame: {
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_gamma", content: [{ type: "text", text: "Async agent launched successfully.\nagentId: a5e1c0 (internal ID - do not mention to user.)" }] }] },
    tool_use_result: { status: "async_launched", isAsync: true, agentId: "a5e1c0", description: "Check gamma", prompt: PROMPT, outputFile: "/tmp/a5e1c0.output", canReadOutputFile: true },
  } },
  { text: "Gamma is being checked." },
  { endTurn: true },
  fromSubagent("assistant", [{ type: "tool_use", id: "toolu_g1", name: "Bash", input: { command: "echo gamma" } }]),
  { untilRelease: true },
  fromSubagent("user", [{ type: "tool_result", tool_use_id: "toolu_g1", content: "gamma" }]),
  { frame: { type: "system", subtype: "task_notification", task_id: "a5e1c0", tool_use_id: "toolu_gamma", status: "completed", output_file: "/tmp/a5e1c0.output", summary: "Gamma report: it printed gamma." } },
  { notificationTurn: true },
];

const gate = mkdtempSync(join(tmpdir(), "dusk-bg-subagent-"));
const release = join(gate, "release");
let fixture: VerificationServer;
let cli: (...args: string[]) => Promise<any>;
let botId: string;
let mainThread: string;
const get = async <T>(path: string): Promise<T> => (await (await fetch(`${fixture.info.url}${path}`, { headers: { origin: fixture.info.url } })).json()) as T;
const messages = async (threadId: string) => (await get<{ messages: Message[] }>(`/api/threads/${threadId}/messages?limit=200`)).messages;
const gamma = async () => (await get<{ bots: Array<{ id: string; tasks: Task[] }> }>("/api/bots?messages=0")).bots
  .find((bot) => bot.id === botId)!.tasks.find((task) => task.parent?.threadId === mainThread);

beforeAll(async () => {
  fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_SCRIPT: JSON.stringify(SCRIPT), FAKE_CLAUDE_RELEASE: release });
  cli = (...args: string[]) => runControlDusk([...args, "--url", fixture.info.url]) as Promise<any>;
  const { bot } = await cli("new-bot", "--name", "Sage");
  botId = bot.id;
  mainThread = bot.activeTaskId;
  await cli("send", "--bot", botId, "--task", mainThread, "--text", "Check gamma in the background.");
}, 120_000);

afterAll(async () => {
  await fixture?.close();
  rmSync(gate, { recursive: true, force: true });
}, 60_000);

describe("a Claude bot's subagent that Claude Code runs in the background", () => {
  it("stays running after its call returns and its turn's result arrives, and is done once its task_notification reports", async () => {
    await expect.poll(async () => {
      const view = await gamma();
      return { status: view?.subagent?.status, ranAfterTurnResult: view ? (await messages(view.threadId)).some((m) => m.tool?.name === "Bash") : false };
    }, { timeout: 30_000 }).toEqual({ status: "running", ranAfterTurnResult: true });

    writeFileSync(release, "");
    await cli("wait", "--bot", botId, "--task", mainThread, "--timeout", "60");
    const view = (await gamma())!;
    expect(view.subagent).toEqual({ status: "done" });
    const shown = (await messages(view.threadId)).filter((m) => m.role === "bot").map((m) => m.kind === "activity" ? `${m.tool?.name} -> ${m.tool?.output} (${m.tool?.ok})` : m.text);
    expect(shown).toEqual(["Bash -> gamma (true)", "Gamma report: it printed gamma."]);
    const row = (await messages(mainThread)).find((m) => m.kind === "activity" && m.tool?.name === "Subagent #Check gamma");
    expect(row?.tool?.ok).toBe(true);
  }, 120_000);
});
