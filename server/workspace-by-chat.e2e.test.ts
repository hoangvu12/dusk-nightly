import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";

const HELLO = "Hi, I'm Scout. I keep watch on your competitors. Which ones should I start with?";
const QUILL = "Hi, I'm Quill. I draft your weekly report. Want this week's now?";
const agents = (name: string, input: Record<string, unknown>) => ({ server: "agents", name, input });

it("a bot makes a bot from a template, gives it an automation, the new bot says hello and makes a bot its person asks it for", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "dusk-workspace-by-chat-"));
  const fixture = await launchVerificationServer({
    ...process.env,
    FAKE_CLAUDE_REPLIES: JSON.stringify(["Made Scout and told it you like short reports.", HELLO, "Made Quill for your weekly report.", QUILL]),
    FAKE_CLAUDE_REPLY_STATE: join(scratch, "replies.state"),
    FAKE_CLAUDE_TOOL_CALLS_BY_TURN: JSON.stringify([
      [
        agents("list_team_library", {}),
        agents("create_bot", { template: "research", name: "Scout", role: "Competitor watcher", color: "purple" }),
        agents("trigger", { action: "create", when: "schedule", name: "Competitor watch", instructions: "Check the competitors' sites and send me what changed.",
          schedule: { type: "daily", time: "09:00" }, for_bot_id: "Scout" }),
        agents("session_search", { since: "1d" }),
      ],
      [],
      // Scout is no Chief: it makes a bot only because the person asks it directly
      [agents("create_bot", { name: "Quill", role: "Report writer", instructions: "Draft the person's weekly report from the week's notes, short and plain." })],
      [],
    ]),
  });
  const cli = (...args: string[]) => runControlDusk([...args, "--url", fixture.info.url]) as Promise<any>;
  const get = async (path: string) => (await (await fetch(`${fixture.info.url}${path}`)).json()) as any;
  const rows = async (threadId: string) => (await get(`/api/threads/${encodeURIComponent(threadId)}/messages?limit=200`)).messages as Array<{
    role: string; kind: string; text?: string; tool?: { name: string; ok?: boolean; output?: string; result?: string } }>;
  try {
    const [dusk] = (await get("/api/bots")).bots as any[];
    expect(dusk.defaultBot).toBeDefined();
    await cli("send", "--bot", dusk.id, "--text", "Make me a bot that watches my competitors, and tell it I prefer short reports.");

    await expect.poll(async () => ((await get("/api/bots")).bots as any[]).some((bot) => bot.name === "Scout"), { timeout: 60_000 }).toBe(true);
    const scout = ((await get("/api/bots")).bots as any[]).find((bot) => bot.name === "Scout");
    // the template's look and instructions, with the name and role the bot chose
    expect(scout).toMatchObject({ title: "Competitor watcher", color: "purple" });
    expect(scout.mascotBody).toEqual(expect.any(String));

    // it greets in its own chat at once, with no line from the person
    await expect.poll(async () => (await rows(scout.threadId)).some((row) => row.role === "bot" && row.text === HELLO), { timeout: 60_000 }).toBe(true);
    expect((await rows(scout.threadId)).filter((row) => row.role === "user")).toEqual([]);

    await expect.poll(async () => (await rows(dusk.threadId)).some((row) => row.text === "Made Scout and told it you like short reports."), { timeout: 60_000 }).toBe(true);
    // the automation belongs to Scout
    await expect.poll(async () => ((await get("/api/routines")).routines as any[]).find((routine) => routine.name === "Competitor watch")?.botId, { timeout: 30_000 }).toBe(scout.id);

    await expect.poll(async () => (await rows(dusk.threadId)).some((row) => row.text === "Made Scout and told it you like short reports."), { timeout: 60_000 }).toBe(true);
    const results = (await rows(dusk.threadId)).filter((row) => row.tool).map((row) => [row.tool!.name, row.tool!.ok]);
    expect(results).toEqual([["list_team_library", true], ["create_bot", true], ["trigger", true], ["session_search", true]]);

    // an ordinary bot asked directly by its person makes a bot too, and that one says hello
    expect(scout.chiefOfStaff).toBeFalsy();
    await cli("send", "--bot", scout.id, "--text", "Make me a bot that drafts my weekly report.");
    await expect.poll(async () => ((await get("/api/bots")).bots as any[]).find((bot) => bot.name === "Quill")?.title, { timeout: 60_000 }).toBe("Report writer");
    const quill = ((await get("/api/bots")).bots as any[]).find((bot) => bot.name === "Quill");
    expect(quill.section ?? "").toBe(scout.section ?? "");
    await expect.poll(async () => (await rows(quill.threadId)).some((row) => row.role === "bot" && row.text === QUILL), { timeout: 60_000 }).toBe(true);
  } finally {
    await fixture.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}, 150_000);
