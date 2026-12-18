import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

import { launchVerificationServer, runControlDusk, type VerificationServer } from "../scripts/control-dusk.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { agentsEnv } from "./testing/mounted-mcp.ts";

const SKILL = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nDo it plainly.\n`;
const OWN = "newsletter-format", EVERY_BOT = "house-style", ASSIGNED = "git-flow", IMPORTED = "review-pr", NATIVE = "release-notes";

type Bot = { id: string; threadId: string; name: string; mcpServers?: string[] };
let fixture: VerificationServer;
let gates: string;
let gate: string;
let chief: Bot, untouched: Bot, edited: Bot;
const owner = randomBytes(32).toString("base64url");
const realFetch = globalThis.fetch;

async function api(method: string, path: string, body?: unknown, expected = 200, token?: string) {
  const response = await fetch(fixture.info.url + path, { method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : { origin: fixture.info.url }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json() as any;
  expect(response.status, `${method} ${path}: ${JSON.stringify(result)}`).toBe(expected);
  return result;
}

function plantInFixtureHome(path: string, text: string) {
  const full = join(fixture.info.dataDir, ...path.split("/"));
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

async function claudeTurnSkills(bot: Bot) {
  writeFileSync(gate, "finish");
  await runControlDusk(["send", "--bot", bot.id, "--task", bot.threadId, "--text", "Draft this week's issue", "--url", fixture.info.url]);
  await runControlDusk(["wait", "--bot", bot.id, "--task", bot.threadId, "--timeout", "60", "--url", fixture.info.url]);
  const dump = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")) as { systemPrompt?: string; settings?: { skillOverrides?: Record<string, string> } | null };
  return {
    told: (names: string[]) => names.filter((name) => (dump.systemPrompt ?? "").includes(`- ${name}: `)),
    off: Object.entries(dump.settings?.skillOverrides ?? {}).filter(([, state]) => state === "off").map(([name]) => name).sort(),
  };
}

async function whileChiefTurnHeldOpen(ask: string, act: (manage: (body: unknown) => Promise<any>, token: string) => Promise<void>) {
  if (existsSync(gate)) unlinkSync(gate);
  if (existsSync(fixture.fixtureDumpPath)) unlinkSync(fixture.fixtureDumpPath);
  await runControlDusk(["send", "--bot", chief.id, "--task", chief.threadId, "--text", ask, "--url", fixture.info.url]);
  await expect.poll(() => existsSync(fixture.fixtureDumpPath), { timeout: 15_000 }).toBe(true);
  const token = agentsEnv(JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")).mcpConfig.mcpServers.agents).DUSK_COMMS_TOKEN as string;
  await act((body) => api("POST", "/api/internal/bot-skills", body, 200, token), token);
  writeFileSync(gate, "finish");
  await runControlDusk(["wait", "--bot", chief.id, "--task", chief.threadId, "--timeout", "60", "--url", fixture.info.url]);
}

beforeAll(async () => {
  gates = mkdtempSync(join(tmpdir(), "dusk-skill-switches-"));
  gate = join(gates, "finish");
  globalThis.fetch = (input, init = {}) => realFetch(input, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), "x-dusk-desktop-owner": owner } });
  fixture = await launchVerificationServer({ ...process.env, DUSK_TEST_DESKTOP_OWNER_TOKEN: owner, FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_SLOW_FINISH_GATE: gate });

  plantInFixtureHome(`.codex/skills/${IMPORTED}/SKILL.md`, SKILL(IMPORTED, "Reviews a pull request."));
  expect((await api("POST", "/api/setup-import", { skills: true, tools: true })).skills.added).toEqual([IMPORTED]);
  plantInFixtureHome(`.claude/skills/${NATIVE}/SKILL.md`, SKILL(NATIVE, "Writes release notes."));
  await api("PATCH", "/api/app-settings", { claudeUserSkills: true });
  await api("PATCH", "/api/config", { features: { skillsLibrary: true } });
  for (const [name, description] of [[EVERY_BOT, "Writes in the house style."], [ASSIGNED, "Branches, commits and merges with git."]] as const) {
    await api("POST", "/api/skills-library", { text: SKILL(name, description) }, 201);
    await api("PATCH", `/api/skills-library/${name}`, { enabled: true });
  }
  await api("PATCH", `/api/skills-library/${EVERY_BOT}`, { everyBot: true });

  const claude = (await api("GET", "/api/instances")).instances.find((item: any) => item.instanceId === "claude");
  const make = async (name: string) => (await api("POST", "/api/bots", { name, modelSelection: { instanceId: "claude", model: claude.models.default } }, 201)).bot as Bot;
  chief = await make("Chief");
  await api("PATCH", `/api/bots/${chief.id}`, { chiefOfStaff: true });
  untouched = await make("Untouched");
  edited = await make("Edited");
}, 120_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  await fixture?.close();
  if (gates) await removeTempDir(gates);
});

it("on the person's ask the Chief makes a bot that starts with none of the shared skills and only the MCP servers it names, and switches on only what its role needs", async () => {
  let writer: Bot | undefined;
  await whileChiefTurnHeldOpen("Make me a bot that writes the weekly newsletter.", async (manage, token) => {
    const created = await api("POST", "/api/internal/create-bot", {
      fromBotId: chief.id, fromThreadId: chief.threadId, name: "Newsletter Writer", role: "Writes the weekly newsletter",
      instructions: "Write the weekly newsletter.", greet: false, mcpServers: ["notes"],
    }, 201, token);
    writer = (await api("GET", "/api/bots")).bots.find((bot: Bot) => bot.id === created.id);
    expect(writer!.mcpServers).toEqual(["notes"]);

    const listed = (await manage({ action: "list", forBotId: writer!.id })).text as string;
    for (const name of [EVERY_BOT, IMPORTED, NATIVE]) expect(listed).toContain(`${name} (off`);
    expect(listed).not.toContain(ASSIGNED);

    await manage({ action: "enable", forBotId: writer!.id, name: EVERY_BOT });
    await manage({ action: "install", forBotId: writer!.id, skillMd: SKILL(OWN, "Lays out the newsletter.") });
    const after = (await manage({ action: "list", forBotId: writer!.id })).text as string;
    for (const name of [IMPORTED, NATIVE]) expect(after).toContain(`${name} (off`);
    for (const name of [EVERY_BOT, OWN]) expect(after).toContain(`${name} (on`);
  });

  const seen = await claudeTurnSkills(writer!);
  expect(seen.told([OWN, EVERY_BOT, IMPORTED])).toEqual([OWN, EVERY_BOT]);
  expect(seen.off).toEqual([NATIVE]);
  const other = await claudeTurnSkills(untouched);
  expect(other.told([EVERY_BOT, IMPORTED])).toEqual([EVERY_BOT, IMPORTED]);
  expect(other.off).toEqual([]);

  await whileChiefTurnHeldOpen("Give Newsletter Writer my git skills.", async (manage) => {
    await manage({ action: "enable", forBotId: "Newsletter Writer", name: ASSIGNED });
    expect((await manage({ action: "list", forBotId: writer!.id })).text).toContain(`${ASSIGNED} (on`);
  });
  const later = await claudeTurnSkills(writer!);
  expect(later.told([OWN, ASSIGNED, EVERY_BOT, IMPORTED])).toEqual([OWN, ASSIGNED, EVERY_BOT]);
  expect(later.off).toEqual([NATIVE]);
}, 240_000);

it("the Skills list switches one skill of each kind off, and back on, for one bot only", async () => {
  await api("POST", `/api/bots/${edited.id}/skill-template`, { name: OWN, description: "Lays out the newsletter.", source: "e2e", text: SKILL(OWN, "Lays out the newsletter."), enabled: true }, 201);
  await api("PUT", `/api/bots/${edited.id}/skills-library`, { skills: [ASSIGNED] });
  expect((await claudeTurnSkills(edited)).told([OWN, ASSIGNED, EVERY_BOT, IMPORTED])).toEqual([OWN, ASSIGNED, EVERY_BOT, IMPORTED]);

  for (const name of [OWN, ASSIGNED, EVERY_BOT, IMPORTED, NATIVE]) await api("PATCH", `/api/bots/${edited.id}/skills/${name}`, { enabled: false });
  const listed = (await api("GET", `/api/bots/${edited.id}/skills`)).skills as Array<{ name: string; enabled: boolean }>;
  expect(Object.fromEntries(listed.map((skill) => [skill.name, skill.enabled]))).toEqual({ [OWN]: false, [ASSIGNED]: false, [EVERY_BOT]: false, [IMPORTED]: false, [NATIVE]: false });
  const off = await claudeTurnSkills(edited);
  expect(off.told([OWN, ASSIGNED, EVERY_BOT, IMPORTED])).toEqual([]);
  expect(off.off).toEqual([NATIVE]);
  const other = await claudeTurnSkills(untouched);
  expect(other.told([EVERY_BOT, IMPORTED])).toEqual([EVERY_BOT, IMPORTED]);
  expect(other.off).toEqual([]);

  for (const name of [OWN, ASSIGNED, EVERY_BOT, IMPORTED, NATIVE]) await api("PATCH", `/api/bots/${edited.id}/skills/${name}`, { enabled: true });
  const on = await claudeTurnSkills(edited);
  expect(on.told([OWN, ASSIGNED, EVERY_BOT, IMPORTED])).toEqual([OWN, ASSIGNED, EVERY_BOT, IMPORTED]);
  expect(on.off).toEqual([]);
}, 240_000);
