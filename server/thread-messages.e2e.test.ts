import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DevicesView } from "../shared/device-link.ts";
import { runControlDusk } from "../scripts/control-dusk.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "testing", "fake-claude-cli.ts");
const HELD = [{ name: "Bash", input: { command: "sleep 600" }, hold: true }];

type Host = "desktopD" | "serverA" | "serverB";
type Call = { tool: string; arguments: Record<string, unknown> };
type Bot = { id: string; name: string; threadId: string; busy?: boolean; tasks: Array<{ threadId: string; title: string; busy?: boolean; hostedOn?: string }> };
type Line = { role: string; kind: string; text?: string; tool?: { name: string }; peerAsk?: { name: string } };

let linked: LinkedServers;
const servers = {} as Record<Host, LinkedServer>;
const helpers = {} as Record<Host, Bot>;
let scratch: string;
const file = (name: string) => join(scratch, name);

const bots = async (host: Host): Promise<Bot[]> => ((await (await fetch(`${servers[host].url}/api/bots?messages=0`)).json()) as { bots: Bot[] }).bots;
const history = async (host: Host, botId: string, threadId: string): Promise<Line[]> =>
  ((await runControlDusk(["messages", "--bot", botId, "--task", threadId, "--limit", "200", "--url", servers[host].url])) as { messages: Line[] }).messages;
const hostedTasks = async (host: Host) => (await bots(host)).flatMap((bot) => bot.tasks.filter((task) => task.hostedOn === servers[host].id));
const userLines = async (host: Host, botId: string, threadId: string) => (await history(host, botId, threadId)).filter((line) => line.role === "user").map((line) => line.text ?? "");
const activities = async (host: Host, botId: string, threadId: string) => (await history(host, botId, threadId)).filter((line) => line.kind === "activity").map((line) => line.tool?.name ?? "");
const threadLabel = async (host: Host, threadId: string) => {
  const bot = (await bots(host)).find((one) => one.threadId === threadId)!;
  const task = bot.tasks.find((one) => one.threadId === threadId);
  return task ? `#${task.title}` : `@${bot.name}`;
};
const results = (host: Host): string[] => existsSync(file(`${host}-results.jsonl`))
  ? readFileSync(file(`${host}-results.jsonl`), "utf8").split("\n").filter(Boolean)
    .map((line) => (JSON.parse(line) as { content: Array<{ text: string }> | string }).content)
    .map((content) => (typeof content === "string" ? content : content.map((part) => part.text).join("\n")))
  : [];
const tools = (host: Host, calls: unknown[]) => writeFileSync(file(`${host}-tools.json`), JSON.stringify(calls));

const message = (threadId: string, text: string): Call => ({ tool: "message_thread", arguments: { thread_id: threadId, message: text } });
const startOn = (device: string, title: string): Call => ({ tool: "start_thread", arguments: { title, message: `Do ${title}.`, device } });
const threadIdIn = (text: string) => /thread id: ([\w-]+)/.exec(text)![1]!;

async function quiet(): Promise<void> {
  await expect.poll(async () => {
    const views = await Promise.all(Object.values(servers).map(async (server) => (await (await fetch(`${server.url}/api/bots?messages=0`)).json()) as {
      bots: Bot[]; groups: Array<{ busyBotId?: string }>; botQueuedMessages: Record<string, unknown>;
    }));
    return views.every((view) => !Object.keys(view.botQueuedMessages).length && !view.groups.some((room) => room.busyBotId)
      && !view.bots.some((bot) => bot.busy || bot.tasks.some((task) => task.busy)));
  }, { timeout: 60_000, interval: 250 }).toBe(true);
}

async function scripted(host: Host, calls: Call[], trigger: () => Promise<unknown>): Promise<string[]> {
  const before = results(host).length;
  tools(host, calls.map((call) => ({ server: "agents", name: call.tool, input: call.arguments })));
  await trigger();
  await expect.poll(() => results(host).length, { timeout: 60_000 }).toBeGreaterThanOrEqual(before + calls.length);
  tools(host, []);
  return results(host).slice(before);
}

async function desktopDTurn(bot: Bot, calls: Call[]): Promise<string[]> {
  await quiet();
  const said = await scripted("desktopD", calls, () => runControlDusk(["send", "--bot", bot.id, "--text", "go", "--url", servers.desktopD.url]));
  await runControlDusk(["wait", "--bot", bot.id, "--task", bot.threadId, "--timeout", "60", "--url", servers.desktopD.url]);
  return said;
}

async function engines(host: Host): Promise<void> {
  const server = servers[host];
  await server.stop();
  const environment = {
    FAKE_CLAUDE_TOOL_CALLS_FILE: file(`${host}-tools.json`), FAKE_CLAUDE_TOOL_RESULTS: file(`${host}-results.jsonl`),
    FAKE_CLAUDE_RELEASE: file("release"), FAKE_CLAUDE_DUMP_DIR: file(`${host}-dumps`),
  };
  writeFileSync(join(server.dataDir, "config.json"), JSON.stringify({ language: "en", instances: { claude: { driver: "claudeAgent", displayName: "Fixture", config: { cli: FAKE_CLI }, environment } } }));
  await server.start();
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "dusk-thread-messages-"));
  linked = await launchLinkedServers(["desktop-d", "server-a", "server-b"]);
  [servers.desktopD, servers.serverA, servers.serverB] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
  for (const host of ["desktopD", "serverA", "serverB"] as const) {
    tools(host, []);
    mkdirSync(file(`${host}-dumps`));
    await engines(host);
  }
  await vi.waitFor(async () => {
    const views = await Promise.all(Object.values(servers).map(async (server) => (await (await fetch(`${server.url}/api/devices`)).json()) as DevicesView));
    expect(views.every((view) => view.devices.length === 3 && view.devices.every((device) => device.online))).toBe(true);
  }, { timeout: 30_000, interval: 250 });
  for (const host of ["desktopD", "serverA", "serverB"] as const) helpers[host] = (await bots(host))[0]!;
}, 240_000);

afterAll(async () => {
  await linked?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}, 60_000);

describe("messages between threads on different devices", () => {
  let steered: string;

  it("a parent's follow-up reaches its running child on another device, shows in both histories, and the child reads it on its next turn", async () => {
    const parent = helpers.desktopD;
    tools("serverA", HELD);
    steered = threadIdIn((await desktopDTurn(parent, [startOn("server-a", "Steer me")]))[0]!);
    await expect.poll(async () => (await hostedTasks("serverA")).find((task) => task.threadId === steered)?.busy, { timeout: 30_000 }).toBe(true);

    const [sent] = await scripted("desktopD", [message(steered, "Also count the folders.")], () => runControlDusk(["send", "--bot", parent.id, "--text", "go", "--url", servers.desktopD.url]));
    expect(sent).toBe("Sent to #Steer me on server-a. It is running, so it reads this when its current turn ends.");
    await runControlDusk(["wait", "--bot", parent.id, "--task", parent.threadId, "--timeout", "60", "--url", servers.desktopD.url]);
    expect(await activities("desktopD", parent.id, parent.threadId)).toContain("Sent a message to #Steer me on server-a");

    const line = `From your parent thread ${await threadLabel("desktopD", parent.threadId)} on desktop-d [thread id: ${parent.threadId}]:\n\nAlso count the folders.`;
    expect(await userLines("serverA", helpers.desktopD.id, steered)).not.toContain(line);
    writeFileSync(file("release"), "");
    await expect.poll(async () => userLines("serverA", helpers.desktopD.id, steered), { timeout: 30_000 }).toContain(line);
    const page = (await (await fetch(`${servers.serverA.url}/api/threads/${steered}/messages?limit=200`)).json()) as { messages: Line[] };
    expect(page.messages.find((one) => one.text === line)?.peerAsk?.name).toBe(parent.name);
    await expect.poll(() => readdirSync(file("serverA-dumps")).some((name) => readFileSync(join(file("serverA-dumps"), name), "utf8").includes("Also count the folders.")), { timeout: 30_000 }).toBe(true);
    await expect.poll(async () => (await userLines("desktopD", parent.id, parent.threadId)).filter((text) => text.startsWith(`#Steer me on server-a finished [thread id: ${steered}]`)), { timeout: 30_000 }).toHaveLength(1);
    tools("serverA", []);
    rmSync(file("release"));
  }, 240_000);

  it("a message to a finished child starts a new turn there, whose result resumes the parent again", async () => {
    const parent = helpers.desktopD;
    const [sent] = await desktopDTurn(parent, [message(steered, "One more: name the biggest file.")]);
    expect(sent).toBe("Sent to #Steer me on server-a. It was not running, so this starts a new turn there.");
    await expect.poll(async () => {
      const lines = await history("serverA", helpers.desktopD.id, steered);
      const asked = lines.findIndex((one) => one.role === "user" && one.text?.endsWith("\n\nOne more: name the biggest file."));
      return asked >= 0 && lines.slice(asked + 1).some((one) => one.role === "bot" && one.kind === "text");
    }, { timeout: 30_000 }).toBe(true);
    await expect.poll(async () => (await userLines("desktopD", parent.id, parent.threadId)).filter((text) => text.startsWith(`#Steer me on server-a finished [thread id: ${steered}]`)), { timeout: 30_000 }).toHaveLength(2);
  }, 240_000);

  it("two siblings on different devices message each other, and a child messages its parent", async () => {
    const parent = helpers.desktopD;
    const [leftStarted, rightStarted] = await desktopDTurn(parent, [startOn("server-a", "Left"), startOn("server-b", "Right")]);
    const [left, right] = [threadIdIn(leftStarted!), threadIdIn(rightStarted!)];
    await quiet();

    const [leftSaid] = await scripted("serverA", [message(right, "I take files A to M.")], () => desktopDTurn(parent, [message(left, "Agree a split with Right.")]));
    expect(leftSaid).toBe("Sent to #Right on server-b. It was not running, so this starts a new turn there.");
    await expect.poll(async () => userLines("serverB", helpers.desktopD.id, right), { timeout: 30_000 }).toContain(`From your sibling thread #Left on server-a [thread id: ${left}]:\n\nI take files A to M.`);
    expect(await activities("serverA", helpers.desktopD.id, left)).toContain("Sent a message to #Right on server-b");
    await quiet();

    const said = await scripted("serverB", [message(left, "Fine, I take N to Z."), message(parent.threadId, "We split the files.")], () => desktopDTurn(parent, [message(right, "Answer Left.")]));
    expect(said).toEqual([
      "Sent to #Left on server-a. It was not running, so this starts a new turn there.",
      `Sent to ${await threadLabel("desktopD", parent.threadId)} on desktop-d. It was not running, so this starts a new turn there.`,
    ]);
    await expect.poll(async () => userLines("serverA", helpers.desktopD.id, left), { timeout: 30_000 }).toContain(`From your sibling thread #Right on server-b [thread id: ${right}]:\n\nFine, I take N to Z.`);
    await expect.poll(() => userLines("desktopD", parent.id, parent.threadId), { timeout: 30_000 }).toContain(`From your child thread #Right on server-b [thread id: ${right}]:\n\nWe split the files.`);
    expect(await activities("serverB", helpers.desktopD.id, right)).toEqual(expect.arrayContaining(["Sent a message to #Left on server-a", `Sent a message to ${await threadLabel("desktopD", parent.threadId)} on desktop-d`]));
  }, 240_000);

  it("a child messages its parent in a room and reports its result there", async () => {
    await quiet();
    const { channel } = await runControlDusk(["new-channel", "--name", "Planning", "--members", helpers.desktopD.id, "--url", servers.desktopD.url]) as { channel: { id: string; activeTaskId: string } };
    const [sent] = await scripted("serverA", [message(channel.activeTaskId, "The outline is ready.")], () => scripted("desktopD", [startOn("server-a", "Outline")], () =>
      runControlDusk(["send-channel", "--channel", channel.id, "--text", "Start planning.", "--url", servers.desktopD.url])));
    expect(sent).toContain("Sent to #Planning on desktop-d.");
    const lines = async () => ((await (await fetch(`${servers.desktopD.url}/api/threads/${channel.activeTaskId}/messages`)).json()) as { messages: Line[] }).messages.map((line) => line.text);
    await expect.poll(lines, { timeout: 30_000 }).toEqual(expect.arrayContaining([expect.stringContaining("The outline is ready."), expect.stringContaining("#Outline on server-a finished")]));
  }, 120_000);

  it("refuses messages to threads outside the sender's family, from a parent and from a child", async () => {
    const parent = helpers.desktopD;
    await runControlDusk(["new-bot", "--name", "Other", "--url", servers.desktopD.url]);
    const other = (await bots("desktopD")).find((bot) => bot.name === "Other")!;
    const stranger = threadIdIn((await desktopDTurn(other, [startOn("server-a", "Stranger")]))[0]!);
    await expect.poll(async () => (await userLines("desktopD", other.id, other.threadId)).some((text) => text.startsWith("#Stranger on server-a finished")), { timeout: 30_000 }).toBe(true);
    const left = (await hostedTasks("serverA")).find((task) => task.title === "Left")!.threadId;
    const refusal = (threadId: string) => `Couldn't send that message: Thread ${threadId} is not in this thread's family. A thread can message only its parent, the threads it started on other devices, and its siblings (the other threads its parent started there).`;

    expect(await desktopDTurn(parent, [message(stranger, "Hi."), message(helpers.serverA.threadId, "Hi.")])).toEqual([refusal(stranger), refusal(helpers.serverA.threadId)]);
    await quiet();
    expect(await scripted("serverA", [message(stranger, "Hi."), message(helpers.serverA.threadId, "Hi.")], () => desktopDTurn(parent, [message(left, "Say hi around.")])))
      .toEqual([refusal(stranger), refusal(helpers.serverA.threadId)]);
    await quiet();
    expect((await userLines("serverA", other.id, stranger)).filter((text) => text.startsWith("From "))).toEqual([]);
    expect((await userLines("serverA", helpers.serverA.id, helpers.serverA.threadId)).filter((text) => text.startsWith("From "))).toEqual([]);
  }, 240_000);
});
