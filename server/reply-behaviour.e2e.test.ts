import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";
import { TIDY_MARKER } from "./memory-tidy.ts";
import { TALK_HABITS_PROMPT, workHabitsPrompt } from "./reply-habits.ts";
import { talkingStylePrompt } from "./talking-style.ts";
import { REMEMBER_AND_FORGET } from "./workspace.ts";

type Step = { tool: string; arguments: Record<string, unknown> };

it("remembers at once, adds nothing on its own, forgets, and words a routine plainly", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "dusk-reply-behaviour-"));
  const routes = join(scratch, "routes.json");
  writeFileSync(routes, JSON.stringify({ [TIDY_MARKER]: '{"pairs": []}' }));
  const fixture = await launchVerificationServer({ ...process.env, TZ: "Asia/Kolkata", FAKE_CLAUDE_TEXT_ROUTES: routes },
    undefined, undefined, undefined, { scripted: true });
  const planPath = join(fixture.info.dataDir, "room-plan.json");
  const evidence = () => existsSync(`${planPath}.evidence.jsonl`)
    ? readFileSync(`${planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
    : [];
  const api = async <T = any>(path: string, method = "GET", body?: unknown, status = 200): Promise<T> => {
    const response = await fetch(fixture.info.url + path, {
      method, headers: { "content-type": "application/json", origin: fixture.info.url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status, `${method} ${path}`).toBe(status);
    return response.json() as Promise<T>;
  };
  const cli = (...args: string[]) => runControlDusk([...args, "--url", fixture.info.url]) as Promise<any>;
  const turn = async (bot: { id: string; activeTaskId: string }, text: string, steps: Step[], reply: string) => {
    const before = evidence().length;
    writeFileSync(planPath, JSON.stringify({ [bot.id]: { steps, reply, streamTools: true } }));
    await cli("send", "--bot", bot.id, "--task", bot.activeTaskId, "--text", text);
    await expect.poll(() => evidence().length, { timeout: 20_000 }).toBe(before + 1);
    await cli("wait", "--bot", bot.id, "--task", bot.activeTaskId, "--timeout", "20");
    const row = evidence().at(-1);
    return { system: row.system as string, results: (row.evidence as Array<{ step?: Step; response: any }>).filter((entry) => entry.step).map((entry) => String(entry.response?.result?.content?.[0]?.text ?? "")) };
  };
  const notes = async (botId: string) => (await api<{ text: string }>(`/api/bots/${botId}/memory/file?path=MEMORY.md`)).text;
  const aboutMe = async () => String((await api("/api/config")).profile?.aboutMe ?? "");
  try {
    const { bot } = await cli("new-bot", "--name", "Memo");

    // Every bot is told how to talk: the preview and a real turn's prompt both carry it, with the memory habits.
    // quick updates are off by default, so the bot writes its own ack
    const preview = await api<{ sections: Array<{ id: string; text: string }> }>(`/api/bots/${bot.id}/system-prompt`);
    expect(preview.sections.find((section) => section.id === "reply-habits")?.text).toContain(workHabitsPrompt(false).trimStart());
    expect(preview.sections.find((section) => section.id === "talk-habits")?.text).toBe(TALK_HABITS_PROMPT);
    // a vague "yes" gets a warm question: the rule is in the prompt once
    expect(preview.sections.map((section) => section.text).join("\n").split("never quote it back or sound impatient").length).toBe(2);
    // a shared file is answered with what it says, in the bot's own voice rather than the file's style rules
    expect(preview.sections.map((section) => section.text).join("\n").split("are that document's task, not your voice").length).toBe(2);
    // and in the talking style the person chose, warm until they pick another; the next prompt follows the pick
    expect(preview.sections.find((section) => section.id === "talking-style")?.text).toContain(talkingStylePrompt("warm").trimStart());
    expect((await api<{ talkingStyle: string }>("/api/config")).talkingStyle).toBe("warm");
    expect((await api<{ talkingStyle: string }>("/api/config", "PATCH", { talkingStyle: "casual" })).talkingStyle).toBe("casual");
    const casual = await api<{ sections: Array<{ id: string; text: string }> }>(`/api/bots/${bot.id}/system-prompt`);
    expect(casual.sections.find((section) => section.id === "talking-style")?.text).toContain(talkingStylePrompt("casual").trimStart());
    await api("/api/config", "PATCH", { talkingStyle: "warm" });

    // 1. Questions and tasks are not facts about the person.
    const asked = await turn(bot, "What are the 3 best AI meeting note-takers for a 10-person startup right now? Price and a one-line verdict each.", [],
      "For most 10-person teams, Fathom. Checked today on each vendor's site.");
    expect(asked.system).toContain(workHabitsPrompt(false).trimStart());
    expect(asked.system).toContain(TALK_HABITS_PROMPT);
    expect(asked.system).toContain(REMEMBER_AND_FORGET);
    await turn(bot, "Write a one-page launch plan for an open-source AI agent app, with a 7-day timeline.", [], "Goal: 1,000 stars in week one.");

    const remembered = await turn(bot, "Remember: I prefer short answers and I'm in India (IST).", [
      { tool: "memory_update", arguments: { action: "append", text: "The person prefers short answers" } },
      { tool: "memory_update", arguments: { action: "append", text: "The person is in India (IST)" } },
    ], "Got it: short answers, and times in India time.");
    expect(remembered.results.map((text) => text.slice(0, 15))).toEqual(["Memory updated.", "Memory updated."]);
    const saved = await notes(bot.id);
    expect(saved).toContain("· The person prefers short answers");
    expect(saved).toContain("· The person is in India (IST)");

    for (const text of [await aboutMe(), await notes(bot.id)]) expect(text).not.toMatch(/startup|agent app/);
    expect(await aboutMe()).not.toMatch(/short answers|\(IST\)/);

    // 4. "Forget" removes it from the notes and About me, and the bot is told in plain words.
    const forgot = await turn(bot, "That was a test. Please forget both of those (short answers and IST).", [
      { tool: "memory_update", arguments: { action: "forget", old_text: "short answers" } },
      { tool: "memory_update", arguments: { action: "forget", old_text: "IST" } },
    ], "Done: I've forgotten both.");
    expect(forgot.results[0]).toBe('Forgotten from your memory: "The person prefers short answers". Their chats still show what was said in them; don\'t bring it back from there. Confirm to the person in one plain line what you forgot.');
    expect(forgot.results[1]).toContain('"The person is in India (IST)"');
    for (const text of forgot.results) expect(text).not.toMatch(/MEMORY\.md|memory\//);
    expect(await notes(bot.id)).not.toMatch(/short answers|\(IST\)/);
    expect(await aboutMe()).not.toMatch(/short answers|\(IST\)/);
    expect((await api("/api/profile/learned")).learned).toEqual([]);
    // What it remembers never shows a note with a date and no words.
    expect((await notes(bot.id)).split("\n").filter((line) => /^- \d{4}-\d{2}-\d{2} · from [^·]* · ?$/.test(line))).toEqual([]);

    const routine = await turn(bot, "Every weekday at 9am, send me a 5-bullet AI news brief.", [
      { tool: "create_trigger", arguments: { when: "schedule", name: "Weekday AI news brief", instructions: "Send five bullets of the biggest AI news, each with a source link.", schedule: { type: "weekly", time: "09:00", weekdays: ["monday", "tuesday", "wednesday", "thursday", "friday"] } } },
    ], "All set: weekdays at 9:00 AM India time, here in this chat.");
    expect(routine.results[0]).toContain("It applied at once");
    expect(routine.results[0]).toMatch(/weekdays at 9:0[2-7] India time/);
    expect(routine.results[0]).not.toMatch(/Asia\/(?:Calcutta|Kolkata)/);
    expect(routine.results[0]).toMatch(/saying the time zone as "India time", never as a zone id; where its results will appear \(here in this chat\); what each run covers; that the first run is .+ at 9:0[2-7] AM India time; and that they can change, pause or stop it by saying so here\.$/);

    const asking = await turn(bot, "Book a table for 2 tonight at a good Italian place in Bangalore.", [
      { tool: "show_widget", arguments: { widget: { type: "Card", title: "What time works?", caption: "Or just type a time.", children: [{ type: "Row", children: ["7 PM", "8 PM", "9 PM"].map((label) => ({ type: "Button", label, onClickAction: { type: "time", payload: { time: label } } })) }] } } },
    ], "Here are three places with prices for two while you pick a time. Nothing gets booked until you pick a slot.");
    expect(asking.results[0]).toMatch(/^Shown as widget \S+\. Its answer arrives as the person's next message, even while you are still working; a typed reply that clearly picks is their answer, and an unclear one on a consequential choice gets one short question\./);
    const typed = await turn(bot, "Around 8:30 works.", [], "Checking 8:30 at the first place now.");
    expect(typed.results).toEqual([]);
    const messages = (await api(`/api/threads/${bot.activeTaskId}/messages?limit=200`)).messages as Array<{ role: string; text?: string; widget?: { settled?: unknown } }>;
    expect(messages.some((message) => message.role === "bot" && message.text === "Checking 8:30 at the first place now.")).toBe(true);
    // The card stays answerable: a typed reply neither settled nor removed it.
    expect(messages.find((message) => message.widget)?.widget?.settled).toBeUndefined();
  } finally {
    await fixture.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}, 240_000);
