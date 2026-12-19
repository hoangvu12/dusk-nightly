import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";
import { agentsEnv, connectMcp, type McpConnection } from "./testing/mounted-mcp.ts";

it("bounds a real skill read, retrieves its tail, isolates owners and expires stopped capabilities", async () => {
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
  const held = async (bot: any, threadId = bot.activeTaskId) => {
    rmSync(dumpFile, { force: true });
    await cli("send", "--bot", bot.id, "--task", threadId, "--text", "Hold this isolated verification turn open.");
    await expect.poll(() => existsSync(dumpFile), { timeout: 15_000 }).toBe(true);
    const mounted = JSON.parse(readFileSync(dumpFile, "utf8")).mcpConfig.mcpServers.agents;
    expect(agentsEnv(mounted).DUSK_THREAD_ID).toBe(threadId);
    const connection = connectMcp(mounted, { PATH: process.env.PATH, HOME: fixture.info.dataDir });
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
    expect(preview.length).toBeLessThan(17_000);
    const id = /id "(r-[0-9a-f-]{36})"/.exec(preview)?.[1];
    expect(id).toBeTruthy();
    const read = await first.tool("tool_result_read", { id, offset: 16_000 });
    expect(read.isError).toBeFalsy();
    expect(read.content[0].text.length).toBeLessThan(17_000);
    let tail = "";
    let offset = 16_000;
    while (true) {
      const page = await api(`/api/internal/tool-result?id=${id}&offset=${offset}`, undefined, first.token);
      expect(page.status).toBe(200);
      expect(Buffer.from(page.body.text).toString()).toBe(page.body.text);
      tail += page.body.text;
      if (page.body.nextOffset === page.body.length) break;
      expect(page.body.nextOffset).toBeGreaterThan(offset);
      offset = page.body.nextOffset;
    }
    expect(tail).toMatch(/Step-\d+/);
    for (let i = 0; i < 70; i++) expect(preview.slice(0, 16_000) + tail).toContain(`Step-${String(i).padStart(2, "0")}`);
    evidence.push({ preview, read, tailIncludesLastStep: true });
    expect((await api(`/api/internal/tool-result?id=${id}`)).status).toBe(401);
    const sibling = (await api(`/api/bots/${bot.id}/tasks`, { title: "Sibling scope" })).body.task;
    const second = await held(bot, sibling.threadId);
    expect((await second.tool("tool_result_read", { id })).isError).toBe(true);
    expect((await api(`/api/internal/tool-result?id=${id}&fromThreadId=${bot.threadId}`, undefined, second.token)).status).toBe(403);
    const other = (await cli("new-bot", "--name", "Other owner")).bot;
    const third = await held(other);
    expect((await third.tool("tool_result_read", { id })).isError).toBe(true);
    expect((await api("/api/internal/tool-result", { text: "x".repeat(128 * 1024 + 1) }, first.token)).status).toBe(400);
    expect((await first.tool("tool_result_read", { id, offset: -1 })).isError).toBe(true);
    await cli("messages", "--bot", bot.id, "--task", bot.threadId);
    await cli("interrupt", "--bot", bot.id, "--task", bot.threadId);
    await expect.poll(async () => (await api(`/api/internal/tool-result?id=${id}`, undefined, first.token)).status).toBe(401);
    await expect.poll(async () => (await api("/api/bots")).body.bots.find((b: any) => b.id === bot.id)
      .tasks.find((t: any) => t.threadId === bot.threadId).busy).toBe(false);
    const resumed = await held(bot);
    expect((await resumed.tool("tool_result_read", { id, offset: 16_000 })).isError).toBeFalsy();
    evidence.push({ checks: ["real skill read capped", "tail retrievable", "unauthenticated refused", "sibling thread refused",
      "other bot refused", "spoofed thread refused", "oversize save refused", "stopped capability revoked", "next turn can read own result"] });
  } finally {
    try {
      await Promise.all(connections.map((connection) => connection.close()));
      const path = `${fixture.info.logPath}.tool-results.json`;
      writeFileSync(path, JSON.stringify({ url: fixture.info.url, log: fixture.info.logPath, evidence }, null, 2), { mode: 0o600 });
      console.info(`Tool-result fixture evidence: ${path}`);
    } finally { await fixture.close(); }
  }
}, 90_000);
