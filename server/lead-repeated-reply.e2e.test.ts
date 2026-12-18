import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";

it("gives a lead's requester its last reply when that reply repeats the one before it word for word", async () => {
  const fixture = await launchVerificationServer({}, undefined, undefined, undefined, { scripted: true });
  const { url, dataDir } = fixture.info;
  const planPath = join(dataDir, "room-plan.json");
  const cyGate = join(dataDir, "cy-gate");
  const plans: Record<string, { turns: any[] }> = {};
  const providerTurns = (): any[] => existsSync(`${planPath}.evidence.jsonl`)
    ? readFileSync(`${planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
  const cli = (...args: string[]) => runControlDusk([...args, "--url", url]) as Promise<any>;
  const coordinate = (botId: string, key: string, message: string) =>
    ({ tool: "coordinate_bots", arguments: { bot_ids: [botId], request_key: key, message }, expectError: false });
  const plan = (botId: string, ...turns: any[]) => { (plans[botId] ??= { turns: [] }).turns.push(...turns); writeFileSync(planPath, JSON.stringify(plans)); };
  const turnsOf = (botId: string) => providerTurns().filter(turn => turn.botId === botId);
  try {
    const clive = (await cli("new-bot", "--name", "Clive", "--section", "Operations")).bot;
    const ada = (await cli("new-bot", "--name", "Ada", "--section", "Operations")).bot;
    const bea = (await cli("new-bot", "--name", "Bea", "--section", "Operations")).bot;
    const cy = (await cli("new-bot", "--name", "Cy", "--section", "Operations")).bot;

    plan(clive.id,
      { steps: [coordinate(ada.id, "lead-ada", "Have Bea and Cy each run a check; do not run them yourself.")], reply: "Handed to Ada." },
      { reply: "Ada reported." });
    plan(ada.id,
      { steps: [coordinate(bea.id, "check-bea", "Run the first check."), coordinate(cy.id, "check-cy", "Run the second check.")], reply: "Handed to Bea and Cy." },
      { reply: "The checks are in." },
      { reply: "The checks are in." });
    plan(bea.id, { reply: "First check done." });
    plan(cy.id, { reply: "Second check done.", gateFile: cyGate });

    await cli("send", "--bot", clive.id, "--task", clive.activeTaskId, "--text", "Ask Ada to have Bea and Cy run the checks.");
    await expect.poll(() => turnsOf(ada.id).length, { timeout: 30_000 }).toBe(2);
    writeFileSync(cyGate, "go");
    await expect.poll(() => turnsOf(clive.id).length, { timeout: 30_000 }).toBe(2);
    expect(turnsOf(ada.id)).toHaveLength(3);
    const adaRead = turnsOf(clive.id)[1].reads.join("\n");
    expect(adaRead).toContain('What @Ada said: "The checks are in."');
    expect(adaRead).not.toContain("end_turn");
  } finally {
    console.info(JSON.stringify({ providerTurns: providerTurns().map(turn => ({ botId: turn.botId, threadId: turn.threadId, reads: turn.reads })) }));
    await fixture.close();
  }
}, 150_000);
