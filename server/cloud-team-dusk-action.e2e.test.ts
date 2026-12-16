import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

import { launchCloudSendFixture, type CloudSendFixture, type CloudTeamFixture } from "../scripts/testing/cloud-send-fixture.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

const OLIVE = { email: "olive@acme.test", role: "owner" as const };
const MIRA = { email: "mira@acme.test", role: "member" as const };
const ENGINE = `process.env.FAKE_CLAUDE_ROOM_PLAN = process.env.FAKE_CLAUDE_FIXTURE_DIR + "/plan.json";`;

type Bot = { id: string; threadId: string; defaultBot?: { person?: string } };

let fx: CloudSendFixture, team: CloudTeamFixture;
let olive = "", mira = "";

const planPath = () => join(team.home, "plan.json");
const turn = (key: string) => (existsSync(`${planPath()}.evidence.jsonl`)
  ? readFileSync(`${planPath()}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []).find((one) => one.planKey === key);
const ownDusk = async (token: string) => ((await team.as(token, "GET", "/api/bots")).body.bots as Bot[]).find((bot) => bot.defaultBot?.person)!;

beforeAll(async () => {
  fx = await launchCloudSendFixture({ onePasswordToken: `ops_fake-team-${randomBytes(8).toString("hex")}`, team: { id: "team-acme-30", name: "Acme", engine: ENGINE } });
  team = fx.team!;
  olive = (await team.pair(OLIVE)).token!;
  mira = (await team.pair(MIRA)).token!;
}, hostTimeout(120_000));

afterAll(async () => {
  await fx?.close();
});

it("reads the asking member's inbox, not the Owner's", async () => {
  const maus = await ownDusk(mira);
  const hers = (await team.as(mira, "GET", "/api/inbox")).body as { botId: string };
  const owners = (await team.as(olive, "GET", "/api/inbox")).body as { botId: string };
  expect(hers.botId).toBeTruthy();
  expect(hers.botId).not.toBe(owners.botId);
  writeFileSync(planPath(), JSON.stringify({ [maus.id]: { script: [
    { key: "T30-INBOX", match: ["T30-INBOX"], reply: "Read it.", steps: [{ tool: "dusk_action", arguments: { action: "inbox", input: {} } }] },
  ] } }));
  expect((await team.as(mira, "POST", `/api/bots/${maus.id}/messages`, { text: "T30-INBOX: what's in my inbox?", threadId: maus.threadId })).status).toBe(202);
  await expect.poll(() => turn("T30-INBOX") !== undefined, { timeout: 60_000 }).toBe(true);
  const read = String(turn("T30-INBOX").evidence.find((entry: any) => entry?.step).response.result?.content?.[0]?.text ?? "");
  expect(read).toContain("Open my inbox: done.");
  expect(read).toContain(`"botId":"${hers.botId}"`);
  expect(read).not.toContain(`"botId":"${owners.botId}"`);
}, hostTimeout(120_000));
