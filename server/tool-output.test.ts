import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";

import { agentToolsDir, deleteThreadToolOutputs, expireDeletedChatMarkers, readToolOutput, resumeChatDeletions, saveToolOutput } from "./tool-output.ts";
import { FILE_MAX_BYTES, SPILL_BYTES } from "./tool-output-file.ts";
import { ensureTaskWorkspace } from "./workspace.ts";

const owner = { botId: "bot-out", threadId: "thread-out" };
const pathOf = (text: string) => /(?:saved|written) to (\S+\.txt)/.exec(text)![1]!;

it("keeps output at the threshold inline and saves one byte more", () => {
  const at = "a".repeat(SPILL_BYTES - 2) + "é";
  expect(saveToolOutput(owner, at)).toEqual({ text: at });
  const over = `${at}b`;
  const saved = saveToolOutput(owner, over);
  expect(saved.saved).toMatchObject({ bytes: SPILL_BYTES + 1, lines: 1, truncated: false });
  expect(readFileSync(pathOf(saved.text), "utf8")).toBe(over);
  if (process.platform !== "win32") expect(statSync(pathOf(saved.text)).mode & 0o777).toBe(0o600);
});

it("masks secrets before the preview and the file, and never splits a character in the preview", () => {
  const secret = `ghp_${"x".repeat(36)}`;
  const text = `${"🌱".repeat(3_999)}${secret}\n${"line\n".repeat(5_000)}`;
  const { text: shown, saved } = saveToolOutput(owner, text);
  expect(shown).not.toContain(secret);
  expect(readFileSync(saved!.path, "utf8")).not.toContain(secret);
  expect(Buffer.from(shown).toString()).toBe(shown);
  expect(Buffer.byteLength(shown)).toBeLessThan(16_400);
  expect(shown.indexOf(saved!.path)).toBeLessThan(200);
  expect(saved!.lines).toBe(5_001);
});

it("writes even a tiny result to a file when asked, showing only where it went", () => {
  const { text, saved } = saveToolOutput(owner, '{"rows":[1,2]}', { pathOnly: true });
  expect(text).not.toContain("rows");
  expect(text).toContain(`"$file:${saved!.path}"`);
  expect(JSON.parse(readFileSync(saved!.path, "utf8"))).toEqual({ rows: [1, 2] });
});

it("lays out one-line JSON so line ranges are useful", () => {
  const { saved } = saveToolOutput(owner, JSON.stringify({ items: Array.from({ length: 2_000 }, (_, i) => ({ i, name: `item ${i}` })) }));
  expect(saved!.lines).toBeGreaterThan(8_000);
  expect(readToolOutput(owner, saved!.path, { offset: -3 }).text).toContain("[End of file:");
});

it("stops the file at its limit and says so", () => {
  const { text, saved } = saveToolOutput(owner, "z".repeat(FILE_MAX_BYTES + 10));
  expect(saved!.truncated).toBe(true);
  expect(saved!.bytes).toBeLessThan(FILE_MAX_BYTES + 100);
  expect(text).toContain("so the file stops there");
});

it("shows a preview and no path when the file cannot be written", () => {
  const blocked = { botId: "bot-out", threadId: "thread-blocked" };
  writeFileSync(join(ensureTaskWorkspace(blocked.botId, blocked.threadId), "agent-tools"), "not a folder");
  const { text, saved } = saveToolOutput(blocked, "q".repeat(30_000));
  expect(saved).toBeUndefined();
  expect(text).toContain("could not be saved");
  expect(text).not.toContain("agent-tools");
});

it("reads numbered line ranges from the start, from the end and past the end", () => {
  const { saved } = saveToolOutput(owner, Array.from({ length: 30_000 }, (_, i) => `row ${i + 1}`).join("\n"));
  const first = readToolOutput(owner, saved!.path, { offset: 700, limit: 31 }).text;
  expect(first).toMatch(/^ {3}700\trow 700\n/);
  expect(first).toContain("   730\trow 730\n[Lines 700–730 of 30,000. Continue with offset 731.]");
  expect(readToolOutput(owner, saved!.path, { offset: -2 }).text).toBe(" 29999\trow 29999\n 30000\trow 30000\n[End of file: 30,000 lines.]");
  expect(readToolOutput(owner, saved!.path, { offset: 30_001 }).text).toBe("[Line 30001 is past the end: the file has 30,000 lines.]");
  const paged = readToolOutput(owner, saved!.path).text;
  expect(Buffer.byteLength(paged)).toBeLessThanOrEqual(16_100);
  expect(paged).toMatch(/Continue with offset \d+/);
});

it("walks through a line too long for one page", () => {
  const { saved } = saveToolOutput(owner, `${"x".repeat(30_000)}END\nnext`);
  const page = readToolOutput(owner, saved!.path).text;
  const column = Number(/column (\d+)/.exec(page)![1]);
  const rest = readToolOutput(owner, saved!.path, { offset: 1, column }).text;
  const row = (text: string) => /^ +1\t(.*)$/m.exec(text)![1];
  expect(row(page) + row(rest)).toBe(`${"x".repeat(30_000)}END`);
});

it("reads only this bot's files in this chat, whatever the path says", () => {
  const { saved } = saveToolOutput(owner, "s".repeat(30_000));
  const name = saved!.path.split(/[\\/]/).pop()!;
  expect(readToolOutput({ ...owner, threadId: "thread-other" }, saved!.path).isError).toBe(true);
  expect(readToolOutput({ ...owner, botId: "bot-other" }, saved!.path).isError).toBe(true);
  expect(readToolOutput(owner, `/somewhere/else/agent-tools/${name}`).isError).toBeFalsy();
  expect(readToolOutput(owner, "/etc/passwd").isError).toBe(true);
  expect(readToolOutput(owner, `${dirname(saved!.path)}/../../../../etc/agent-tools/x.txt`).isError).toBe(true);
});

it("deletes every bot's saved outputs in a deleted chat and nothing else", () => {
  const room = "thread-room";
  const one = saveToolOutput({ botId: "bot-a", threadId: room }, "a".repeat(30_000)).saved!.path;
  const two = saveToolOutput({ botId: "bot-b", threadId: room }, "b".repeat(30_000)).saved!.path;
  const kept = saveToolOutput(owner, "c".repeat(30_000)).saved!.path;
  const note = join(dirname(one), "notes.md");
  writeFileSync(note, "mine");
  deleteThreadToolOutputs(room);
  expect([existsSync(one), existsSync(two), existsSync(kept), existsSync(note)]).toEqual([false, false, true, true]);
  expect(readdirSync(dirname(one))).toEqual(["notes.md"]);
});

it("saves nothing in a deleted chat, even for a bot that never saved there", () => {
  deleteThreadToolOutputs("thread-gone");
  const late = saveToolOutput({ botId: "bot-late", threadId: "thread-gone" }, "d".repeat(30_000));
  expect(late.saved).toBeUndefined();
  expect(late.text).toContain("could not be saved");
  expect(existsSync(dirname(agentToolsDir({ botId: "bot-late", threadId: "thread-gone" })))).toBe(false);
});

it("finishes a deletion that could not remove a file when the server starts again", () => {
  const path = saveToolOutput({ botId: "bot-a", threadId: "thread-stuck" }, "e".repeat(30_000)).saved!.path;
  chmodSync(dirname(path), 0o500);
  deleteThreadToolOutputs("thread-stuck");
  chmodSync(dirname(path), 0o700);
  expect(existsSync(path)).toBe(true);
  resumeChatDeletions();
  expect(existsSync(path)).toBe(false);
});

it("forgets a deleted chat a day later, once none of its turns can still be running", () => {
  const owner = { botId: "bot-a", threadId: "thread-expired" };
  deleteThreadToolOutputs(owner.threadId);
  expireDeletedChatMarkers();
  expect(saveToolOutput(owner, "f".repeat(30_000)).saved).toBeUndefined();
  expireDeletedChatMarkers(Date.now() + 25 * 60 * 60 * 1000);
  expect(saveToolOutput(owner, "f".repeat(30_000)).saved).toBeDefined();
});
