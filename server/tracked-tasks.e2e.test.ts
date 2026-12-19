import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";
import { request } from "../scripts/mcp-server.ts";
import { WORKER_WRITE_REFUSAL } from "./agent-tool-policy.ts";

it("tracks a thread's job from launch to review, keeps the thread from writing memory, refuses a second thread for it, cancels what a stop ends, and shows only the safe part", async () => {
  const session = await launchVerificationServer(process.env, undefined, undefined, undefined, { scripted: true });
  const cli = (...args: string[]) => runControlDusk(args, { env: { DUSK_URL: session.info.url } }) as Promise<any>;
  const api = (path: string, method = "GET") => request(path, { method }, session.info.url) as Promise<any>;
  try {
    const planner = (await cli("new-bot", "--name", "Planner")).bot;
    const planPath = join(session.info.dataDir, "room-plan.json");
    const never = join(session.info.dataDir, "never");
    const building = join(session.info.dataDir, "build-started");
    writeFileSync(planPath, JSON.stringify({
      [planner.id]: { script: [
        { key: "T1", match: ["T1-JOB"], steps: [
          { tool: "create_tracked_tasks", arguments: { tasks: [{ title: "Venue shortlist", body: "Three venues near the office\nprivate: the budget is 4k" }] } },
          { tool: "start_thread", arguments: { title: "Venues", message: "T1-WORK: find three venues", task_id: "PLA-1" } },
        ], reply: "T1: on it." },
        { key: "T1-WORK", match: ["T1-WORK"], steps: [{ tool: "memory_log", arguments: { text: "Found three venues" }, expectError: true }, { internal: "/api/internal/memory/log", arguments: { text: "Found three venues" }, expectError: true }], reply: "Three venues: Hall A, Loft B, Barn C." },
        { key: "BACK", match: ["finished [thread id:"], repeat: true, reply: "Venues: Hall A, Loft B, Barn C." },
        { key: "T2", match: ["T2-AGAIN"], steps: [{ tool: "start_thread", arguments: { title: "Venues again", message: "T2-WORK", task_id: "PLA-1" } }], reply: "T2: asked." },
        { key: "T3", match: ["T3-LONG"], steps: [{ tool: "start_thread", arguments: { title: "Long build", message: "T3-WORK: build it" } }], reply: "T3: building." },
        { key: "T3-WORK", match: ["T3-WORK"], readyFile: building, gateFile: never, reply: "T3-WORK late: built." },
        { key: "T4", match: ["T4-STOP"], steps: [{ tool: "stop_thread", arguments: { all: true } }], reply: "Stopped the build." },
      ] },
    }));
    const turns = (): any[] => existsSync(`${planPath}.evidence.jsonl`)
      ? readFileSync(`${planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
    const toolText = (key: string) => turns().find((turn) => turn.planKey === key)?.evidence.filter((entry: any) => entry.step?.tool).map((entry: any) => entry.response.result.content[0].text).join("\n") ?? "";
    const tracked = async () => (await api(`/api/bots/${planner.id}/tracked-tasks`)).tasks as any[];
    const byKey = async (key: string) => (await tracked()).find((task) => task.key === key);
    const threads = async () => ((await api("/api/bots?messages=0")).bots as any[]).find((bot) => bot.id === planner.id).tasks as Array<{ threadId: string; title?: string }>;
    const send = (text: string) => cli("send", "--bot", planner.id, "--task", planner.activeTaskId, "--text", text);
    const settled = () => cli("wait", "--bot", planner.id, "--task", planner.activeTaskId, "--timeout", "30");

    await send("T1-JOB: find venues for the offsite");
    await expect.poll(() => turns().some((turn) => turn.planKey === "BACK"), { timeout: 30_000 }).toBe(true);
    await settled();
    const venues = (await threads()).find((thread) => thread.title === "Venues")!;
    await expect.poll(() => byKey("PLA-1"), { timeout: 15_000 }).toMatchObject({ status: "review", title: "Venue shortlist", firstLine: "Three venues near the office", workerThreadId: venues.threadId });
    expect(JSON.stringify(await tracked())).not.toContain("budget");
    const [hidden, refused] = turns().find((turn) => turn.planKey === "T1-WORK").evidence.filter((entry: any) => entry.step).map((entry: any) => entry.response);
    expect(hidden.error.message).toBe("Unknown tool: memory_log");
    expect(JSON.parse(refused.result.content[0].text)).toEqual({ error: WORKER_WRITE_REFUSAL });

    await send("T2-AGAIN: and once more");
    await expect.poll(() => turns().some((turn) => turn.planKey === "T2"), { timeout: 30_000 }).toBe(true);
    expect(toolText("T2")).toContain(`already has thread #Venues [thread id: ${venues.threadId}]`);
    expect((await threads()).some((thread) => thread.title === "Venues again")).toBe(false);
    await settled();

    await send("T3-LONG: run the long build");
    await expect.poll(() => existsSync(building), { timeout: 30_000 }).toBe(true);
    await expect.poll(async () => (await tracked()).find((task) => task.title === "Long build")?.status, { timeout: 15_000 }).toBe("started");
    await settled();
    await send("T4-STOP: stop everything");
    await expect.poll(() => turns().some((turn) => turn.planKey === "T4"), { timeout: 30_000 }).toBe(true);
    expect(toolText("T4")).toMatch(/^Stopped: #Long build on /);
    expect((await tracked()).find((task) => task.title === "Long build")?.status).toBe("canceled");

    expect((await api(`/api/bots/${planner.id}/tracked-tasks/PLA-1/finish`, "POST")).task).toMatchObject({ status: "done" });
    expect(turns().some((turn) => turn.unplanned)).toBe(false);
  } finally {
    await session.close();
  }
}, 180_000);
