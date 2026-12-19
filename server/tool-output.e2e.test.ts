import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";
import { agentsEnv, connectMcp, type McpConnection } from "./testing/mounted-mcp.ts";
import { TOOL_BRIDGE_ENV } from "./drivers/agents-bridge.ts";
import { AGENTS_ENV_HEADER } from "./routes/own-mcp-http-path.ts";

it("saves a real skill read to the chat's folder, reads every line back, isolates owners and deletes it with the chat", async () => {
  const fixture = await launchVerificationServer({ FAKE_CLAUDE_MODE: "hang" });
  const connections: McpConnection[] = [];
  const evidence: unknown[] = [];
  const cli = async (...args: string[]) => {
    const result = await runControlDusk(args, { env: { DUSK_URL: fixture.info.url } }) as any;
    evidence.push({ args: args.map(arg => arg.length > 200 ? `${arg.slice(0, 200)}…` : arg), result });
    return result;
  };
  const api = async (path: string, body?: unknown, token?: string, method = body === undefined ? "GET" : "POST") => {
    const response = await fetch(`${fixture.info.url}${path}`, { method,
      headers: { origin: fixture.info.url, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) });
    return { status: response.status, body: await response.json() as any };
  };
  const dumpFile = join(fixture.info.dataDir, "fake-claude-dump.json");
  const held = async (bot: any, threadId = bot.activeTaskId, bridged = false) => {
    rmSync(dumpFile, { force: true });
    await cli("send", "--bot", bot.id, "--task", threadId, "--text", "Hold this isolated verification turn open.");
    await expect.poll(() => existsSync(dumpFile), { timeout: 15_000 }).toBe(true);
    const mounted = JSON.parse(readFileSync(dumpFile, "utf8")).mcpConfig.mcpServers.agents;
    expect(agentsEnv(mounted).DUSK_THREAD_ID).toBe(threadId);
    const settings = { ...agentsEnv(mounted), ...(bridged ? { [TOOL_BRIDGE_ENV]: "1" } : {}) };
    const mount = mounted.url ? { ...mounted, headers: { ...mounted.headers, [AGENTS_ENV_HEADER]: Buffer.from(JSON.stringify(settings)).toString("base64url") } } : mounted;
    const connection = connectMcp(mount, { PATH: process.env.PATH, HOME: fixture.info.dataDir });
    connections.push(connection);
    const rpc = (method: string, params?: unknown): Promise<any> => connection.request(method, params);
    await rpc("initialize", { protocolVersion: "2024-11-05" });
    return { token: agentsEnv(mounted).DUSK_COMMS_TOKEN,
      tool: async (name: string, args = {}) => (await rpc("tools/call", { name, arguments: args })).result };
  };
  try {
    expect((await cli("doctor")).ok).toBe(true);
    const record = (await cli("new-bot", "--name", "Skill reader")).bot;
    const bot = { ...record, threadId: record.activeTaskId };
    const steps = Array.from({ length: 70 }, (_, i) => `- Step-${String(i).padStart(2, "0")} ${"s".repeat(440)}`);
    const skill = `---\nname: long-checklist\ndescription: A long checklist.\n---\n\n${steps.join("\n")}\n`;
    expect((await api(`/api/bots/${bot.id}/skill-template`, { name: "long-checklist", description: "A long checklist.", source: "e2e",
      text: skill, enabled: true })).status).toBe(201);
    const first = await held(bot);
    const result = await first.tool("read_skill", { name: "long-checklist" });
    expect(result.isError).toBeFalsy();
    const preview = result.content[0].text as string;
    expect(Buffer.byteLength(preview)).toBeLessThan(17_000);
    const path = /saved to (\S+agent-tools\/[0-9a-f-]{36}\.txt) \(([\d,]+) bytes, ([\d,]+) lines\)/.exec(preview)?.[1];
    expect(path).toBeTruthy();
    expect(readFileSync(path!, "utf8")).toContain("Step-69");
    const last = await first.tool("read_file", { path, offset: -3 });
    expect(last.isError).toBeFalsy();
    expect(last.content[0].text).toContain("Step-69");
    expect(last.content[0].text).toContain("[End of file:");
    let all = "";
    for (let offset = 1; ;) {
      const page = (await first.tool("read_file", { path, offset })).content[0].text as string;
      expect(Buffer.byteLength(page)).toBeLessThan(16_200);
      all += page;
      const next = /Continue with offset (\d+)/.exec(page)?.[1];
      if (!next) break;
      offset = Number(next);
    }
    for (let i = 0; i < 70; i++) expect(all).toContain(`Step-${String(i).padStart(2, "0")}`);
    evidence.push({ preview: preview.slice(0, 400), last });
    expect((await api(`/api/internal/read-file?path=${encodeURIComponent(path!)}`)).status).toBe(401);
    const sibling = (await api(`/api/bots/${bot.id}/tasks`, { title: "Sibling scope" })).body.task;
    const second = await held(bot, sibling.threadId);
    expect((await second.tool("read_file", { path })).isError).toBe(true);
    const other = (await cli("new-bot", "--name", "Other owner")).bot;
    const third = await held(other);
    expect((await third.tool("read_file", { path })).isError).toBe(true);
    expect((await first.tool("read_file", { path: "/etc/passwd" })).isError).toBe(true);
    const stop = async () => {
      await cli("interrupt", "--bot", bot.id, "--task", bot.threadId);
      await expect.poll(async () => (await api("/api/bots")).body.bots.find((b: any) => b.id === bot.id)
        .tasks.find((t: any) => t.threadId === bot.threadId).busy).toBe(false);
    };
    await stop();
    const resumed = await held(bot, bot.threadId, true);
    expect((await resumed.tool("read_file", { path, offset: 1, limit: 1 })).isError).toBeFalsy();
    const written = (await resumed.tool("use_tool", { name: "read_file", arguments: { path, offset: 6, limit: 1 }, write_to_file: true })).content[0].text as string;
    const writtenPath = /Output written to (\S+agent-tools\/[0-9a-f-]{36}\.txt) \(/.exec(written)?.[1];
    expect(written).not.toContain("Step-00");
    expect(readFileSync(writtenPath!, "utf8")).toContain("Step-00");
    const pointer = (await api("/api/internal/tool-output", { text: path, force: true }, resumed.token)).body.text as string;
    const pointerPath = /Output written to (\S+) \(/.exec(pointer)![1];
    const through = await resumed.tool("read_file", { path: `$file:${pointerPath}`, offset: -1 });
    expect(through.content[0].text).toContain("Step-69");
    expect((await resumed.tool("read_file", { path: "$file:/etc/passwd" })).content[0].text).toContain("Nothing was run");
    expect((await second.tool("read_file", { path: `$file:${pointerPath}` })).isError).toBe(true);
    await stop();
    expect((await api(`/api/bots/${bot.id}/tasks/${bot.threadId}`, undefined, undefined, "DELETE")).status).toBeLessThan(300);
    await expect.poll(() => existsSync(path!)).toBe(false);
    evidence.push({ checks: ["real skill read saved to the chat's agent-tools file", "every line readable with read_file", "unauthenticated refused",
      "sibling thread refused", "other bot refused", "other paths refused", "next turn reads its own file", "write_to_file saves even a small result", "$file hands a saved file's text to the next tool, only in its own chat", "deleting the chat deletes the file"] });
  } finally {
    try {
      await Promise.all(connections.map((connection) => connection.close()));
      const path = `${fixture.info.logPath}.tool-output.json`;
      writeFileSync(path, JSON.stringify({ url: fixture.info.url, log: fixture.info.logPath, evidence }, null, 2), { mode: 0o600 });
      console.info(`Tool-output fixture evidence: ${path}`);
    } finally { await fixture.close(); }
  }
}, 90_000);
