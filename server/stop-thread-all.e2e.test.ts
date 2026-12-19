import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";
import { request } from "../scripts/mcp-server.ts";
import { readHandoffs } from "./testing/handoff-rows.ts";

it("stops a running thread and a teammate's hand-off with one stop_thread all call, and the same turn goes on to hand off the new ask", async () => {
  const session = await launchVerificationServer(process.env, undefined, undefined, undefined, { scripted: true });
  const cli = (...args: string[]) => runControlDusk(args, { env: { DUSK_URL: session.info.url } }) as Promise<any>;
  const api = (path: string) => request(path, {}, session.info.url) as Promise<any>;
  try {
    const post = (await cli("new-bot", "--name", "Post")).bot;
    const research = (await cli("new-bot", "--name", "Research")).bot;
    const planPath = join(session.info.dataDir, "room-plan.json");
    const never = join(session.info.dataDir, "never");
    const sweeping = join(session.info.dataDir, "sweep-started");
    const asked = join(session.info.dataDir, "research-started");
    writeFileSync(planPath, JSON.stringify({
      [post.id]: { script: [
        { key: "S1-SWEEP", match: ["S1-SWEEP"], readyFile: sweeping, gateFile: never, reply: "S1-SWEEP late: swept." },
        { key: "S1", match: ["S1-JOB"], steps: [
          { tool: "start_thread", arguments: { title: "Mail sweep", message: "S1-SWEEP: go through the inbox" } },
          { tool: "coordinate_bots", arguments: { bot_ids: [research.id], message: "S1-ASK: find the mailbox host" } },
        ], reply: "S1: on it." },
        { key: "S2", match: ["S2-DROP"], steps: [
          { tool: "stop_thread", arguments: { all: true } },
          { tool: "coordinate_bots", arguments: { bot_ids: [research.id], message: "S2-ASK: check my calendar instead" } },
        ], reply: "Stopped, and asked Research for the calendar." },
        { key: "S2-BACK", match: ["S2-ASK: the calendar is clear"], reply: "Your calendar is clear." },
      ] },
      [research.id]: { script: [
        { key: "S1-ASK", match: ["S1-ASK"], readyFile: asked, gateFile: never, reply: "S1-ASK late: the host is imap.example.test." },
        { key: "S2-ASK", match: ["S2-ASK"], reply: "S2-ASK: the calendar is clear." },
      ] },
    }));
    const turns = (): any[] => existsSync(`${planPath}.evidence.jsonl`)
      ? readFileSync(`${planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
    const tasks = async () => ((await api("/api/bots?messages=0")).bots as any[]).find((bot) => bot.id === post.id).tasks as Array<{ threadId: string; title?: string; busy?: boolean }>;
    const texts = async (threadId: string) => ((await api(`/api/threads/${threadId}/messages`)).messages as any[]).map((row) => row.text ?? "");
    const helpers = () => readHandoffs(session.info.dataDir).filter((node) => node.parentId);

    await cli("send", "--bot", post.id, "--task", post.activeTaskId, "--text", "S1-JOB: tidy my mail");
    await expect.poll(() => existsSync(sweeping) && existsSync(asked), { timeout: 30_000 }).toBe(true);
    const sweep = (await tasks()).find((task) => task.title === "Mail sweep")!;
    expect(sweep.busy).toBe(true);
    expect(helpers().map((node) => node.status)).toEqual(["running"]);
    await expect.poll(() => turns().some((turn) => turn.planKey === "S1"), { timeout: 30_000 }).toBe(true);

    await cli("send", "--bot", post.id, "--task", post.activeTaskId, "--text", "S2-DROP: forget all of that, check my calendar instead");
    await expect.poll(() => turns().some((turn) => turn.planKey === "S2"), { timeout: 30_000 }).toBe(true);
    const [stopped] = turns().find((turn) => turn.planKey === "S2").evidence.filter((entry: any) => entry.step?.tool).map((entry: any) => entry.response.result);
    expect(stopped.isError).toBeFalsy();
    expect(stopped.content[0].text).toMatch(/^Stopped: the hand-off to Research; #Mail sweep on [^\n]+\.$/);
    await expect.poll(async () => (await tasks()).find((task) => task.threadId === sweep.threadId)?.busy, { timeout: 15_000 }).toBeFalsy();

    await expect.poll(() => texts(post.activeTaskId), { timeout: 30_000 }).toContain("Your calendar is clear.");
    await cli("wait", "--bot", post.id, "--task", post.activeTaskId, "--timeout", "30");
    expect(helpers().map((node) => node.status)).toEqual(["cancelled", "completed"]);
    expect((await texts(post.activeTaskId)).filter((text) => /S1-ASK late|S1-SWEEP late/.test(text))).toEqual([]);
    expect(turns().filter((turn) => turn.threadId === post.activeTaskId).map((turn) => turn.planKey)).toEqual(["S1", "S2", "S2-BACK"]);
    expect(turns().some((turn) => turn.unplanned)).toBe(false);
  } finally {
    await session.close();
  }
}, 120_000);
