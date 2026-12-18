import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";

it("leaves automations, teammates and recent work out of a turn's prompt, and trigger_info and list_bots read them live", async () => {
  const fixture = await launchVerificationServer(process.env, undefined, undefined, undefined, { scripted: true });
  const planPath = join(fixture.info.dataDir, "room-plan.json");
  const evidence = () => existsSync(`${planPath}.evidence.jsonl`)
    ? readFileSync(`${planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${fixture.info.url}${path}`, { method,
      headers: { "content-type": "application/json", origin: fixture.info.url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json() as any;
    expect(response.ok, JSON.stringify(value)).toBe(true);
    return value;
  };
  const cli = (...args: string[]) => runControlDusk([...args, "--url", fixture.info.url]) as Promise<any>;
  try {
    const { bot } = await cli("new-bot", "--name", "Payment fixture");
    const { bot: helper } = await cli("new-bot", "--name", "Ledger helper");
    const { task: work } = await api("POST", `/api/bots/${bot.id}/tasks`, { title: "Payment work" });
    const turn = async (who: { id: string }, threadId: string, text: string, plan: unknown) => {
      const before = evidence().length;
      writeFileSync(planPath, JSON.stringify({ [who.id]: plan }));
      await cli("send", "--bot", who.id, "--task", threadId, "--text", text);
      await expect.poll(() => evidence().length, { timeout: 20_000 }).toBe(before + 1);
      await cli("wait", "--bot", who.id, "--task", threadId, "--timeout", "20");
      return evidence().at(-1);
    };
    await turn(helper, helper.activeTaskId, "Reconcile the September ledger.", { reply: "The September ledger balances." });
    await turn(bot, work.threadId, "Watch the fixture payment hourly until delivery.", {
      steps: [{ tool: "trigger", arguments: { action: "create", when: "schedule", name: "Temporary payment monitor",
        instructions: "Check the fixture payment.", schedule: { type: "interval", everyMinutes: 60 } } }], reply: "The hourly monitor is ready.",
    });
    const monitor = (await api("GET", "/api/routines")).routines[0];
    const main = await turn(bot, bot.activeTaskId, "What is set up, and who else is on the team?", {
      steps: [{ tool: "trigger_info", arguments: { action: "list" } }, { tool: "list_bots", arguments: {} }], reply: "One monitor, and the ledger helper.",
    });
    const told = `${main.system}\n${JSON.stringify(main.prompt)}`;
    for (const note of [monitor.id, helper.id, "Your enabled automations", "Your recent work", "recent work with their other bots", "[TEAM ROSTER]", "Team availability"]) {
      expect(told, note).not.toContain(note);
    }
    const said = (tool: string) => main.evidence.find((entry: any) => entry.step?.tool === tool).response.result.content[0].text as string;
    expect(said("trigger_info")).toContain(monitor.id);
    expect(said("trigger_info")).toContain("Temporary payment monitor");
    expect(said("list_bots")).toContain(`Ledger helper [id: ${helper.id}]`);
  } finally { await fixture.close(); }
}, 90_000);
