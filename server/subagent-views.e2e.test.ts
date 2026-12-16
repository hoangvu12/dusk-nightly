import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchVerificationServer, runControlDusk, type VerificationServer } from "../scripts/control-dusk.ts";

type Task = { threadId: string; title: string; parent?: { threadId: string }; subagent?: { status: string } };
type Message = { role: string; kind: string; text?: string; tool?: { name: string; ok?: boolean; input?: string; output?: string }; threadRef?: { threadId: string; title: string }; peerAsk?: { name: string }; turnTerminal?: boolean };

const agentCall = (id: string, description: string, command: string) =>
  ({ type: "tool_use", id, name: "Agent", input: { description, subagent_type: "general-purpose", prompt: `Run \`${command}\` and report its output.` } });
const fromSubagent = (parent: string, role: "assistant" | "user", content: unknown[]) =>
  ({ frame: { type: role, parent_tool_use_id: parent, message: { role, content } } });

const SCRIPT = [
  { frame: { type: "assistant", message: { id: "m-1", role: "assistant", content: [agentCall("toolu_alpha", "Check alpha", "echo alpha"), agentCall("toolu_beta", "Check beta", "echo beta")] } } },
  fromSubagent("toolu_alpha", "assistant", [{ type: "tool_use", id: "toolu_a1", name: "Bash", input: { command: "echo alpha" } }]),
  fromSubagent("toolu_beta", "assistant", [{ type: "tool_use", id: "toolu_b1", name: "Bash", input: { command: "echo beta" } }]),
  fromSubagent("toolu_alpha", "user", [{ type: "tool_result", tool_use_id: "toolu_a1", content: "alpha" }]),
  { frame: { type: "stream_event", parent_tool_use_id: "toolu_beta", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Beta streams" } } } },
  fromSubagent("toolu_beta", "user", [{ type: "tool_result", tool_use_id: "toolu_b1", content: "beta" }]),
  fromSubagent("toolu_alpha", "assistant", [{ type: "text", text: "Alpha report: it printed alpha." }]),
  { frame: { type: "system", subtype: "task_notification", tool_use_id: "toolu_beta", status: "completed", summary: "Beta report: it printed beta." } },
  { frame: { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_alpha", content: [{ type: "text", text: "Alpha report: it printed alpha." }] }] } } },
  { frame: { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_beta", content: [{ type: "text", text: "Beta report: it printed beta." }] }] } } },
  { text: "Both checks passed." },
];

let fixture: VerificationServer;
let botId: string;
let mainThread: string;
const get = async <T>(path: string): Promise<T> => (await (await fetch(`${fixture.info.url}${path}`, { headers: { origin: fixture.info.url } })).json()) as T;
const messages = async (threadId: string) => (await get<{ messages: Message[] }>(`/api/threads/${threadId}/messages?limit=200`)).messages;
const subagentsOf = async (threadId: string) => (await get<{ bots: Array<{ id: string; tasks: Task[] }> }>("/api/bots?messages=0")).bots
  .find((bot) => bot.id === botId)!.tasks.filter((task) => task.parent?.threadId === threadId).sort((a, b) => a.title.localeCompare(b.title));

beforeAll(async () => {
  fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_SCRIPT: JSON.stringify(SCRIPT) });
  const cli = (...args: string[]) => runControlDusk([...args, "--url", fixture.info.url]) as Promise<any>;
  const { bot } = await cli("new-bot", "--name", "Sage");
  botId = bot.id;
  mainThread = bot.activeTaskId;
  await cli("send", "--bot", botId, "--task", mainThread, "--text", "Check alpha and beta at once.");
  await cli("wait", "--bot", botId, "--task", mainThread, "--timeout", "60");
}, 120_000);

afterAll(async () => {
  await fixture?.close();
}, 60_000);

describe("a Claude bot's Task subagents", () => {
  it("each get a read-only view of their own under the conversation that started them, finished once they report back", async () => {
    const views = await subagentsOf(mainThread);
    expect(views.map(({ title, subagent }) => ({ title, subagent }))).toEqual([
      { title: "Check alpha", subagent: { status: "done" } },
      { title: "Check beta", subagent: { status: "done" } },
    ]);
  });

  it("show in the parent as one row each that opens the view, and the parent's reply keeps only its own words", async () => {
    const views = await subagentsOf(mainThread);
    const all = await messages(mainThread);
    const parent = all.slice(all.findIndex((m) => m.role === "user"));
    expect(parent.filter((m) => m.role === "bot" && m.kind === "text").map((m) => m.text)).toEqual(["Both checks passed."]);
    const rows = parent.filter((m) => m.kind === "activity");
    expect(rows.map((m) => ({ name: m.tool?.name, ok: m.tool?.ok, opens: m.threadRef?.threadId }))).toEqual([
      { name: "Subagent #Check alpha", ok: true, opens: views[0]!.threadId },
      { name: "Subagent #Check beta", ok: true, opens: views[1]!.threadId },
    ]);
  });

  it("keep each subagent's ask, tool calls and report in its own view, never mixed with the other's, even a report sent only as its summary", async () => {
    const [alpha, beta] = await subagentsOf(mainThread);
    const shown = (list: Message[]) => list.map((m) => m.kind === "activity" ? `${m.tool?.name}: ${m.tool?.input ?? ""} -> ${m.tool?.output ?? ""} (${m.tool?.ok})` : `${m.role}${m.peerAsk ? ` from ${m.peerAsk.name}` : ""}${m.turnTerminal ? " (reply)" : ""}: ${m.text}`);
    const alphaView = shown(await messages(alpha!.threadId));
    const betaView = shown(await messages(beta!.threadId));
    expect(alphaView).toEqual([
      "user from Sage: Run `echo alpha` and report its output.",
      expect.stringMatching(/^Bash: .*"echo alpha".* -> alpha \(true\)$/s),
      "bot (reply): Alpha report: it printed alpha.",
    ]);
    expect(betaView).toEqual([
      "user from Sage: Run `echo beta` and report its output.",
      expect.stringMatching(/^Bash: .*"echo beta".* -> beta \(true\)$/s),
      "bot (reply): Beta report: it printed beta.",
    ]);
  });

  it("refuse anything written in a subagent's view, so nothing reaches the engine", async () => {
    const [alpha] = await subagentsOf(mainThread);
    const before = await messages(alpha!.threadId);
    const sent = await fetch(`${fixture.info.url}/api/bots/${botId}/messages`, {
      method: "POST", headers: { "content-type": "application/json", origin: fixture.info.url },
      body: JSON.stringify({ threadId: alpha!.threadId, text: "Also check gamma." }),
    });
    expect(sent.status).toBe(403);
    expect(await messages(alpha!.threadId)).toEqual(before);
  });
});
