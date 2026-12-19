import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { closeMessageDb } from "./message-db.ts";

import {
  ensureWorkspace,
  ensureTaskWorkspace,
  listMemoryLogs,
  readMemoryLog,
  isMemoryTopicName,
  listMemoryTopics,
  readMemoryFile,
  readMemoryTopic,
  workspaceDir,
  workspaceLocationsPrompt,
  writeMemoryLog,
  writeMemoryTopic,
  writeMemoryFile,
  memoryDate,
  memoryEntry,
  MEMORY_MAX_LINES,
  WORKSPACES_DIR,
  TASK_WORKSPACES_DIR,
} from "./workspace.ts";

const BOT = "bot-workspace-test";

describe("workspace", () => {
  beforeEach(() => {
    // The search index lives in the messages database; wiping the workspaces without it would leave stale rows.
    closeMessageDb();
    rmSync(DATA_DIR, { recursive: true, force: true });
    rmSync(WORKSPACES_DIR, { recursive: true, force: true });
    rmSync(TASK_WORKSPACES_DIR, { recursive: true, force: true });
  });

  it("describes current and earlier file locations without moving or exposing their contents", () => {
    const shared = ensureWorkspace(BOT);
    const thread = ensureTaskWorkspace(BOT, "thread-first");
    writeFileSync(join(shared, "old.txt"), "existing private file contents");
    const prompt = workspaceLocationsPrompt(BOT, thread, '/projects/quoted "folder"');
    expect(prompt).toContain(JSON.stringify(thread));
    expect(prompt).toContain(JSON.stringify(shared));
    expect(prompt).toContain(JSON.stringify(join(TASK_WORKSPACES_DIR, BOT)));
    expect(prompt).toContain(JSON.stringify('/projects/quoted "folder"'));
    expect(prompt).not.toContain("existing private file contents");
    expect(prompt).toContain("Do not move old files");
    expect(readFileSync(join(shared, "old.txt"), "utf8")).toBe("existing private file contents");
    expect(existsSync(join(thread, "old.txt"))).toBe(false);
    expect(workspaceLocationsPrompt(BOT, undefined)).toContain("inspect the working directory");
  });

  it("tells a bot with attach_file to attach every file or picture meant for the person, and no one else", () => {
    const thread = ensureTaskWorkspace(BOT, "thread-first");
    const prompt = workspaceLocationsPrompt(BOT, thread, undefined, { attachFile: true });
    expect(prompt).toContain("Attach each file or picture they need with attach_file in the same turn (for many, the few that matter)");
    expect(prompt).not.toContain("inline images");
    expect(workspaceLocationsPrompt(BOT, thread)).not.toContain("attach_file");
  });

  it("tells every bot that a chat link opens only files in the conversation's folders", () => {
    const thread = ensureTaskWorkspace(BOT, "thread-first");
    expect(workspaceLocationsPrompt(BOT, thread)).toContain("Chat links and inline images open only files in currentWorkingFolder and sharedBotFolder.");
    expect(workspaceLocationsPrompt(BOT, thread, undefined, { attachFile: true })).toContain("chat links open only files in currentWorkingFolder and sharedBotFolder.");
    expect(workspaceLocationsPrompt(BOT, thread)).toContain("Save a file or picture you want to show in chat there.");
    expect(workspaceLocationsPrompt(BOT, thread)).not.toContain("moved or deleted");
    expect(workspaceLocationsPrompt(BOT, thread, undefined, { lostFolder: "client-site" })).toContain('The folder "client-site" this conversation worked in was moved or deleted');
  });

  it("creates distinct private task desks outside shared memory and refuses path traversal", () => {
    const shared = ensureWorkspace(BOT);
    const first = ensureTaskWorkspace(BOT, "thread-first");
    const second = ensureTaskWorkspace(BOT, "thread-second");
    expect(first).toBe(join(TASK_WORKSPACES_DIR, BOT, "thread-first"));
    expect(first.startsWith(shared)).toBe(false);
    expect(first).not.toBe(second);
    writeFileSync(join(first, "draft.txt"), "first thread only");
    expect(ensureTaskWorkspace(BOT, "thread-first")).toBe(first);
    expect(readFileSync(join(first, "draft.txt"), "utf8")).toBe("first thread only");
    expect(existsSync(join(second, "draft.txt"))).toBe(false);
    if (process.platform !== "win32") expect(statSync(first).mode & 0o777).toBe(0o700);
    for (const bad of ["", "..", "../other", "a/b", "a\\b", "/absolute", "a%2Fb", "x".repeat(129)]) {
      expect(() => ensureTaskWorkspace(bad, "thread")).toThrow("Invalid");
      expect(() => ensureTaskWorkspace(BOT, bad)).toThrow("Invalid");
    }
  });

  it("creates the workspace with a private memory dir and no MEMORY.md, keeping one that exists", () => {
    const dir = ensureWorkspace(BOT);
    expect(dir).toBe(workspaceDir(BOT));
    expect(existsSync(join(dir, "memory"))).toBe(true);
    expect(existsSync(join(dir, "MEMORY.md"))).toBe(false);

    writeFileSync(join(dir, "MEMORY.md"), "# Memory\n- the user prefers pnpm\n");
    ensureWorkspace(BOT);
    expect(readFileSync(join(dir, "MEMORY.md"), "utf8")).toContain("prefers pnpm");
  });

  it("readMemoryFile hands back the WHOLE file, flagging what the budget would cut", () => {
    expect(readMemoryFile(BOT)).toEqual({ text: "", truncated: false });
    ensureWorkspace(BOT);
    expect(readMemoryFile(BOT)).toEqual({ text: "", truncated: false });

    const dir = workspaceDir(BOT);
    const lines = Array.from({ length: MEMORY_MAX_LINES + 50 }, (_, i) => `- fact ${i}`);
    writeFileSync(join(dir, "MEMORY.md"), lines.join("\n"));
    const file = readMemoryFile(BOT);
    expect(file.truncated).toBe(true);
    expect(file.text.split("\n")).toHaveLength(MEMORY_MAX_LINES + 50);

    writeFileSync(join(dir, "MEMORY.md"), "# Memory\n- one fact\n");
    expect(readMemoryFile(BOT)).toEqual({ text: "# Memory\n- one fact\n", truncated: false });
  });

  it("writeMemoryFile round-trips without needing the workspace to exist first", () => {
    writeMemoryFile(BOT, "# Memory\n- written from the panel\n");
    expect(readMemoryFile(BOT).text).toContain("written from the panel");
  });

  it("formats an entry as one dated, sourced line and keeps fenced blocks whole", () => {
    const now = new Date(2026, 8, 10, 12);
    expect(memoryDate(now)).toBe("2026-09-10");
    expect(memoryEntry("  - The user's name is Ada  ", { source: 'chat "Follow-up"', now })).toBe('- 2026-09-10 · from chat "Follow-up" · The user\'s name is Ada');
    expect(memoryEntry("Deploys on Fridays", { now })).toBe("- 2026-09-10 · Deploys on Fridays");
    expect(memoryEntry("first line\n   second line", { source: 'chat "A · B"', now })).toBe('- 2026-09-10 · from chat "A - B" · first line second line');
    const fenced = memoryEntry("Deploy command:\n```sh\nrailway up\n```", { now });
    expect(fenced).toBe("- 2026-09-10 · Deploy command:\n  ```sh\n  railway up\n  ```");
  });

  it("redacts secrets when MEMORY.md is written", () => {
    writeMemoryFile(BOT, `# Memory\n- token: ghp_${"c".repeat(36)}\n`);
    expect(readMemoryFile(BOT).text).not.toContain("c".repeat(36));
    expect(readMemoryFile(BOT).text).toContain("«redacted");
  });

  it("writes and lists day logs, scrubbed and private, and refuses other names", () => {
    writeMemoryLog(BOT, "2026-09-10.md", `- 14:03 · shipped 0.1.70 with token ghp_${"d".repeat(36)}\n`);
    writeMemoryLog(BOT, "2026-09-11.md", "- 09:00 · next day\n");
    expect(readMemoryLog(BOT, "2026-09-10.md")).toBe("- 14:03 · shipped 0.1.70 with token «redacted 40 chars»\n");
    expect(listMemoryLogs(BOT)).toEqual(["2026-09-10.md", "2026-09-11.md"]);
    const dir = workspaceDir(BOT);
    if (process.platform !== "win32") {
      expect(statSync(join(dir, "memory", "log")).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, "memory", "log", "2026-09-10.md")).mode & 0o777).toBe(0o600);
    }
    expect(listMemoryTopics(BOT)).toEqual([]);
    expect(() => writeMemoryLog(BOT, "../MEMORY.md", "x")).toThrow("invalid log name");
    expect(readMemoryLog(BOT, "../MEMORY.md")).toBeNull();
    expect(readMemoryLog("never-ran", "2026-09-10.md")).toBeNull();
  });

  it("writeMemoryTopic keeps the name gate, the scrub and the modes", () => {
    expect(() => writeMemoryTopic(BOT, "../MEMORY.md", "x")).toThrow("invalid topic name");
    writeMemoryTopic(BOT, "keys.md", `token: xoxb-${"e".repeat(30)}\n`);
    expect(readMemoryTopic(BOT, "keys.md")).toContain("«redacted");
    expect(readMemoryTopic(BOT, "keys.md")).not.toContain("e".repeat(30));
    if (process.platform !== "win32") expect(statSync(join(workspaceDir(BOT), "memory", "keys.md")).mode & 0o777).toBe(0o600);
  });

  it("accepts plain single-segment topic names and nothing else", () => {
    for (const good of ["deploys.md", "a.md", "my notes.md", "v1.2-rc.md", "under_score.md", "café.md", "旅行.md"]) {
      expect(isMemoryTopicName(good), good).toBe(true);
    }
    for (const bad of [
      "",
      "no-extension",
      "notes.MD",
      ".hidden.md",
      "..md",
      "../x.md",
      "..%2F..%2Fsecret.md",
      "a/b.md",
      "a\\b.md",
      "\u0000.md",
      `${"a".repeat(300)}.md`,
    ]) {
      expect(isMemoryTopicName(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("lists only valid topic files, with sizes, ignoring everything else", () => {
    const dir = ensureWorkspace(BOT);
    writeFileSync(join(dir, "memory", "deploys.md"), "12345678");
    writeFileSync(join(dir, "memory", "auth.md"), "x");
    writeFileSync(join(dir, "memory", ".draft.md"), "hidden");
    writeFileSync(join(dir, "memory", "notes.txt"), "wrong extension");
    expect(listMemoryTopics(BOT)).toEqual([
      { name: "auth.md", bytes: 1 },
      { name: "deploys.md", bytes: 8 },
    ]);
    expect(listMemoryTopics("never-ran")).toEqual([]);
  });

  it("readMemoryTopic refuses traversal names even when the target exists", () => {
    const dir = ensureWorkspace(BOT);
    writeFileSync(join(dir, "memory", "deploys.md"), "- deploy = pnpm ship\n");
    expect(readMemoryTopic(BOT, "deploys.md")).toContain("pnpm ship");
    expect(readMemoryTopic(BOT, "missing.md")).toBeNull();
    // Real files where a traversal would land: the workspace's own MEMORY.md (one level up) and a sibling outside it.
    writeFileSync(join(dir, "MEMORY.md"), "SECRET-MEMORY");
    writeFileSync(join(WORKSPACES_DIR, "secret.md"), "SECRET-SIBLING");
    expect(readMemoryTopic(BOT, "../MEMORY.md")).toBeNull();
    expect(readMemoryTopic(BOT, "../../secret.md")).toBeNull();
    expect(readMemoryTopic(BOT, "..\\MEMORY.md")).toBeNull();
  });
});

describe("writeMemoryFile atomicity", () => {
  it("replaces MEMORY.md in one step, keeps 0600, and leaves no temp sibling behind", () => {
    const botId = "atomic-bot";
    const dir = ensureWorkspace(botId);
    writeMemoryFile(botId, "# Memory\n\n- first");
    writeMemoryFile(botId, "# Memory\n\n- second, longer than the first write was");
    expect(readFileSync(join(dir, "MEMORY.md"), "utf8")).toBe("# Memory\n\n- second, longer than the first write was");
    // POSIX mode bits are not a thing on Windows: its ACLs report 0o666.
    if (process.platform !== "win32") expect(statSync(join(dir, "MEMORY.md")).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});
