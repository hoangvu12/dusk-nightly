import { expect, it } from "vitest";
import { codex, withLimitFixture, messagesOf, recoveryLines, noticeLines } from "./testing/limit-reset-fixture.ts";

it("with another AI signed in and no backup chosen, that AI carries the turn on by itself and the conversation goes back after the reset", async () => {
  await withLimitFixture({}, async ({ api, control, limit, lift, claudePrompts, evidence }) => {
    const resetsAt = Math.floor(Date.now() / 1000) + 20;
    limit(resetsAt);
    const { bot } = await control("new-bot", "--name", "Kai");
    const threadId = bot.activeTaskId;
    const claudeModel = (await api("GET", "/api/bots")).bots.find((entry: any) => entry.id === bot.id).modelSelection;
    await control("send", "--bot", bot.id, "--task", threadId, "--text", "Draft the launch plan");
    expect((await control("wait", "--bot", bot.id, "--task", threadId, "--timeout", "30")).status).toBe("settled");
    const moved = await messagesOf(api, threadId);
    expect(noticeLines(moved), "Codex carries on by itself").toEqual([expect.stringMatching(/^notice: Verification fixture hit its limit until .+, Codex is answering\.$/)]);
    expect(moved.filter((message) => message.tool?.ok === false).every((message) => message.tool.resolvedAt), "the refused turn shows no card").toBe(true);
    expect(moved.findLast((message) => message.role === "bot" && message.kind === "text")).toMatchObject({ text: "done from fake codex" });
    const task = async (id: string) => (await api("GET", "/api/bots")).bots.find((entry: any) => entry.id === bot.id).tasks.find((entry: any) => entry.threadId === id);
    expect((await task(threadId)).modelSelection.instanceId).toBe("codex");

    lift();
    await expect.poll(() => Date.now() > resetsAt * 1000 + 500, { timeout: 40_000, interval: 500 }).toBe(true);
    await control("send", "--bot", bot.id, "--task", threadId, "--text", "Now polish it");
    expect((await control("wait", "--bot", bot.id, "--task", threadId, "--timeout", "30")).status).toBe("settled");
    const back = await messagesOf(api, threadId);
    expect(recoveryLines(back).at(-1)).toBe("recovery: Verification fixture's limit has reset, so this conversation is back on Verification fixture.");
    expect((await task(threadId)).modelSelection).toEqual(claudeModel);
    expect(back.findLast((message) => message.role === "bot" && message.kind === "text")).toMatchObject({ text: "hello from fake claude" });
    expect(claudePrompts()).toHaveLength(2);
    evidence.push({ moved, back });
  });
}, 180_000);

it("after a restart, a new conversation still starts on the backup that carries on, and the limited Claude is not asked again", async () => {
  await withLimitFixture({ recovery: { enabled: true, backup: codex } }, async ({ api, control, limit, claudePrompts, restart, evidence }) => {
    limit(Math.floor(Date.now() / 1000) + 11 * 86_400);
    const { bot } = await control("new-bot", "--name", "Kai");
    const threadId = bot.activeTaskId;
    const reply = async (id: string) => (await messagesOf(api, id)).findLast((message) => message.role === "bot" && message.kind === "text")?.text;
    await control("send", "--bot", bot.id, "--task", threadId, "--text", "Draft the launch plan");
    await expect.poll(() => reply(threadId), { timeout: 40_000 }).toBe("done from fake codex");
    expect(claudePrompts()).toHaveLength(1);

    await restart();
    const { task: other } = await api("POST", `/api/bots/${bot.id}/tasks`, { title: "After the restart" });
    await control("send", "--bot", bot.id, "--task", other.threadId, "--text", "And the budget");
    expect((await control("wait", "--bot", bot.id, "--task", other.threadId, "--timeout", "30")).status).toBe("settled");
    expect(recoveryLines(await messagesOf(api, other.threadId))).toEqual([expect.stringMatching(/, Codex is answering\.$/)]);
    expect(await reply(other.threadId)).toBe("done from fake codex");
    await control("send", "--bot", bot.id, "--task", threadId, "--text", "Now the timeline");
    expect((await control("wait", "--bot", bot.id, "--task", threadId, "--timeout", "30")).status).toBe("settled");
    expect(claudePrompts(), "no turn went to the limited Claude after the restart").toHaveLength(1);
    const notices = (await api("GET", "/api/notifications")).notifications.filter((entry: any) => entry.kind === "notice");
    expect(notices, "the person heard it once").toHaveLength(1);
    evidence.push({ notices });
  });
}, 180_000);

it("a signed-out Claude with Automatic recovery on: its turns go to the chosen backup, and the way to sign in is said once", async () => {
  await withLimitFixture({ signedOut: true, recovery: { enabled: true, backup: codex } }, async ({ api, control, claudePrompts, evidence }) => {
    const { bot } = await control("new-bot", "--name", "Kai");
    const threadId = bot.activeTaskId;
    const reply = async (id: string) => (await messagesOf(api, id)).findLast((message) => message.role === "bot" && message.kind === "text")?.text;
    await control("send", "--bot", bot.id, "--task", threadId, "--text", "Draft the launch plan");
    expect((await control("wait", "--bot", bot.id, "--task", threadId, "--timeout", "30")).status).toBe("settled");
    expect(await reply(threadId)).toBe("done from fake codex");
    const first = await messagesOf(api, threadId);
    const told = "Verification fixture is signed out on this computer, so Kai is using Codex meanwhile. Sign in again in Settings → Models to keep using Verification fixture.";
    expect(first.flatMap((message) => message.tool?.name?.match(/^(?:recovery|notice):/) ? [message.tool] : [])).toEqual([
      { name: "recovery: Verification fixture is signed out, so Codex took over.", ok: true },
      { name: `notice: ${told}`, ok: true, setup: true },
    ]);
    expect(first.some((message) => message.tool?.ok === false), "no failed turn").toBe(false);
    expect(claudePrompts()).toHaveLength(1);

    const { task: other } = await api("POST", `/api/bots/${bot.id}/tasks`, { title: "Another thing" });
    await control("send", "--bot", bot.id, "--task", other.threadId, "--text", "And the budget");
    expect((await control("wait", "--bot", bot.id, "--task", other.threadId, "--timeout", "30")).status).toBe("settled");
    const next = await messagesOf(api, other.threadId);
    expect(recoveryLines(next)).toEqual(["recovery: Verification fixture is signed out, so Codex took over."]);
    expect(next.some((message) => message.tool?.name?.startsWith("notice:")), "said once, not again").toBe(false);
    expect(await reply(other.threadId)).toBe("done from fake codex");
    expect(claudePrompts(), "the signed-out Claude is not asked again").toHaveLength(1);
    const notified = (await api("GET", "/api/notifications")).notifications as any[];
    expect(notified.filter((entry) => entry.kind === "notice").map((entry) => entry.body)).toEqual([told]);
    evidence.push({ first, next, notified });
  });
}, 180_000);
