import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { journalFile, JOURNAL_DIR } from "./memory-journal.ts";
import { botScope, factsIn, insertFact } from "./memory-library.ts";
import { moveMemoryLayer } from "./memory-move.ts";
import { ensureWorkspace, workspaceDir } from "./workspace.ts";

const at = (layer: string, path: string) => join(workspaceDir(layer), path);
const put = (layer: string, path: string, text: string) => {
  mkdirSync(join(at(layer, path), ".."), { recursive: true });
  writeFileSync(at(layer, path), text);
};

describe("moving one memory layer's notes into another", () => {
  beforeEach(() => {
    rmSync(DATA_DIR, { recursive: true, force: true });
  });

  it("moves the library's facts with their writer and review state, and leaves none behind", async () => {
    insertFact(botScope("maus"), { type: "world", meta: { kind: "person", name: "Ada" }, text: "Ada likes tea", writer: { id: "maus", name: "Maus" } });
    insertFact(botScope("maus"), { type: "workstream", meta: { name: "Launch" }, text: "Launch is in May", writer: null, state: "quarantine" });

    expect(await moveMemoryLayer("maus", "maus--member-p")).toBe(true);
    expect(factsIn([botScope("maus")], ["live", "quarantine"])).toEqual([]);
    expect(factsIn([botScope("maus--member-p")], ["live", "quarantine"]).map(({ text, writerName, state }) => ({ text, writerName, state })).sort((a, b) => a.text.localeCompare(b.text)))
      .toEqual([{ text: "Ada likes tea", writerName: "Maus", state: "live" }, { text: "Launch is in May", writerName: null, state: "quarantine" }]);
  });

  it("moves the notes, topics, logs and journal, merging with what is there, and leaves an empty memory behind", async () => {
    ensureWorkspace("maus");
    put("maus", "MEMORY.md", "# Memory\n\n- old note\n");
    put("maus", "memory/people.md", "- Ada likes tea\n");
    put("maus", "memory/log/2026-11-01.md", "- talked about tea\n");
    put("maus--member-p", "MEMORY.md", "# Memory\n\n- her own note\n");
    put("maus--member-p", "memory/people.md", "- Ada is in Lisbon\n");
    mkdirSync(JOURNAL_DIR, { recursive: true });
    writeFileSync(journalFile("maus"), `${JSON.stringify({ id: "j1", botId: "maus", at: 1, path: "MEMORY.md", before: "x", canRevert: true })}\n`);

    expect(await moveMemoryLayer("maus", "maus--member-p")).toBe(true);
    expect(readFileSync(at("maus--member-p", "MEMORY.md"), "utf8")).toMatch(/her own note[\s\S]*old note/);
    expect(readFileSync(at("maus--member-p", "memory/people.md"), "utf8")).toMatch(/Lisbon[\s\S]*tea/);
    expect(readFileSync(at("maus--member-p", "memory/log/2026-11-01.md"), "utf8")).toContain("talked about tea");
    expect(existsSync(at("maus", "MEMORY.md"))).toBe(false);
    expect(existsSync(at("maus", "memory/people.md"))).toBe(false);
    expect(existsSync(journalFile("maus"))).toBe(false);
    const row = JSON.parse(readFileSync(journalFile("maus--member-p"), "utf8").trim());
    expect(row).toMatchObject({ id: "j1", botId: "maus--member-p", before: null, canRevert: false });
  });

  it("moves nothing from a memory that holds nothing", async () => {
    ensureWorkspace("empty");
    expect(await moveMemoryLayer("empty", "empty--member-p")).toBe(false);
    expect(await moveMemoryLayer("missing", "missing--member-p")).toBe(false);
  });
});
