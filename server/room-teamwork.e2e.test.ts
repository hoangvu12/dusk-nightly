// A realistic room task for three scripted bots (a lead, a researcher, a writer). Each bot's words are fixed per turn, so
// what changes between runs is only the server's routing, turn-taking and context. ROOM_TEAMWORK_METRICS names a JSON file
// the measured numbers are written to.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";

type Message = { id: string; at: number; role: string; kind: string; text?: string; from?: { botId: string }; tool?: { name?: string } };
type Turn = { botId: string; turnIndex: number; system: string; prompt: unknown };
const POLL = { timeout: 45_000, interval: 100 };

function metric(name: string, value: Record<string, unknown>) {
  const file = process.env.ROOM_TEAMWORK_METRICS;
  if (file) appendFileSync(file, `${JSON.stringify({ scenario: name, ...value })}\n`);
}

async function room(plan: (ids: { ada: string; ben: string; cal: string }) => Record<string, unknown>, options: { env?: Record<string, string> } = {}) {
  const session = await launchVerificationServer({ ...process.env, ...options.env }, undefined, undefined, undefined, { scripted: true });
  const { url, dataDir } = session.info;
  const control = (...args: string[]) => runControlDusk([...args, "--url", url]) as Promise<any>;
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(url + path, {
      method,
      headers: body === undefined ? { origin: url } : { "content-type": "application/json", origin: url },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json() as any;
    if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(result)}`);
    return result;
  };
  const make = async (name: string, title: string, description: string) => {
    const bot = (await control("new-bot", "--name", name)).bot as { id: string };
    await api("PATCH", `/api/bots/${bot.id}`, { title, description });
    return bot.id;
  };
  const personal = [
    await make("Ada", "Project lead", "Plans launches and signs off on what ships."),
    await make("Ben", "Researcher", "Pulls usage numbers and checks facts."),
    await make("Cal", "Writer", "Writes launch notes and announcements."),
  ];
  const created = (await api("POST", "/api/groups", { name: "Launch room", memberIds: personal })).group;
  await api("PATCH", `/api/groups/${created.id}/setup`, { action: "skip" });
  const [ada, ben, cal] = created.memberIds as string[];
  const ids = { ada: ada!, ben: ben!, cal: cal! };
  const planPath = join(dataDir, "room-plan.json");
  writeFileSync(planPath, JSON.stringify(plan(ids)));
  const messages = async () => (await api("GET", `/api/threads/${created.threadId}/messages?limit=500`)).messages as Message[];
  const turns = (): Turn[] => existsSync(`${planPath}.evidence.jsonl`)
    ? readFileSync(`${planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  const send = (text: string) => api("POST", `/api/groups/${created.id}/messages`, { text });
  const idle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect.poll(async () => (await api("GET", "/api/bots?messages=0")).groups.find((g: any) => g.id === created.id)?.working, POLL).toBe(false);
  };
  const replies = async (after = 0) => (await messages()).filter((m) => m.role === "bot" && m.kind === "text" && m.at >= after && m.text?.trim());
  return { session, api, ids, roomId: created.id, threadId: created.threadId, messages, replies, turns, send, idle,
    close: () => session.close() };
}

const nameOf = (ids: Record<string, string>, botId?: string) => Object.entries(ids).find(([, id]) => id === botId)?.[0] ?? "?";

describe.skipIf(process.platform === "win32")("a room of three bots works a task together", () => {
  it("an unaddressed task gives every bot a turn, and the bots with nothing to add stay silent", async () => {
    const r = await room((ids) => ({
      [ids.ada]: { reply: "" },
      [ids.ben]: { reply: "" },
      [ids.cal]: { reply: "Draft: CSV exports got faster and now reach every team. Live Monday." },
    }));
    try {
      const sentAt = Date.now();
      await r.send("Write a short launch note for the new export feature.");
      await r.idle();
      const replies = await r.replies(sentAt);
      const responders = new Set(replies.map((m) => m.from?.botId));
      metric("unaddressed", { replies: replies.length, responders: responders.size, duplicates: replies.length - 1, turns: r.turns().length });
      expect(r.turns().map((turn) => nameOf(r.ids, turn.botId)).sort()).toEqual(["ada", "ben", "cal"]);
      expect([...responders]).toEqual([r.ids.cal]);
      expect(replies).toHaveLength(1);
    } finally { await r.close(); }
  }, 90_000);

  it("a hand-off by @mention comes back to the bot that asked, which wraps up for the person", async () => {
    const r = await room((ids) => ({
      [ids.ada]: { turns: [
        { reply: "@Ben can you pull last month's export numbers so I can sign off the launch note?" },
        { reply: "Thanks Ben. Launch note is good to go: exports up 42% last month across 1,204 teams, out Monday." },
      ] },
      [ids.ben]: { turns: [{ reply: "" }, { reply: "Exports went up 42% last month, across 1,204 teams. @Ada over to you to sign off." }] },
      [ids.cal]: { reply: "" },
    }));
    try {
      const sentAt = Date.now();
      await r.send("@Ada we need real numbers in the export launch note before it ships.");
      await r.idle();
      const replies = await r.replies(sentAt);
      const order = replies.map((m) => nameOf(r.ids, m.from?.botId));
      const last = replies.at(-1);
      const wrapped = last?.from?.botId === r.ids.ada && /good to go/.test(last.text ?? "");
      metric("hand-off", { order, turns: r.turns().length, wrappedUp: wrapped, danglingMention: !wrapped && /@Ada/.test(last?.text ?? "") });
      expect(order).toEqual(["ada", "ben", "ada"]);
      expect(wrapped).toBe(true);
      const benTurn = r.turns().filter((t) => t.botId === r.ids.ben).at(-1)!;
      const closing = r.turns().filter((t) => t.botId === r.ids.ada)[1]!;
      // the teammate knows who handed it what; the asker knows this is its closing turn
      expect(JSON.stringify(benTurn.prompt)).toContain("Ada @mentioned you");
      expect(JSON.stringify(closing.prompt)).toContain("Ben answered what you handed them");
    } finally { await r.close(); }
  }, 90_000);

  it("bots that keep tagging each other stop after a bounded number of turns", async () => {
    const loop = (others: string) => ({ reply: `${others} what do you think? Over to you.` });
    const r = await room((ids) => ({
      [ids.ada]: loop("@Ben @Cal"), [ids.ben]: loop("@Ada @Cal"), [ids.cal]: loop("@Ada @Ben"),
    }));
    try {
      const sentAt = Date.now();
      await r.send("@Ada pick a launch date with the team.");
      await r.idle();
      const turns = r.turns();
      const perBot = Object.fromEntries(Object.entries(r.ids).map(([name, id]) => [name, turns.filter((t) => t.botId === id).length]));
      const replies = await r.replies(sentAt);
      metric("tag-loop", { turns: turns.length, perBot, replies: replies.length, maxTurnsOneBot: Math.max(...Object.values(perBot)) });
      expect(Math.max(...Object.values(perBot))).toBeLessThanOrEqual(2);
      expect(turns.length).toBeLessThanOrEqual(6);
    } finally { await r.close(); }
  }, 90_000);

  it("a closing turn with nothing to add sends nothing: no line and no re-ask", async () => {
    const r = await room((ids) => ({
      [ids.ada]: { turns: [{ reply: "@Ben can you confirm Monday works for the launch?" }, { reply: "" }] },
      [ids.ben]: { turns: [{ reply: "" }, { reply: "Monday works, the export build is green. @Ada all set." }] },
      [ids.cal]: { reply: "" },
    }));
    try {
      const sentAt = Date.now();
      await r.send("@Ada is Monday still on?");
      await r.idle();
      const shown = (await r.messages()).filter((m) => m.at >= sentAt && m.role === "bot");
      const reasked = shown.some((m) => m.kind === "activity" && /final message|without/i.test(m.tool?.name ?? ""));
      metric("pass", { turns: r.turns().length, reasked });
      expect(r.turns().map((turn) => nameOf(r.ids, turn.botId)).sort()).toEqual(["ada", "ada", "ben", "ben", "cal"]);
      expect(reasked).toBe(false);
      expect(shown.filter((m) => m.kind === "text").map((m) => nameOf(r.ids, m.from?.botId))).toEqual(["ada", "ben"]);
    } finally { await r.close(); }
  }, 90_000);
});
