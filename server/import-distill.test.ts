import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { keepImported, keepLegacyWaitingImports } from "./import-distill.ts";
import { flushMemoryJournal, readMemoryJournal } from "./memory-journal.ts";
import { closeMessageDb } from "./message-db.ts";
import { ensureWorkspace, readMemoryTopic, WORKSPACES_DIR } from "./workspace.ts";

const BOT = "import-keep";

beforeEach(() => {
  closeMessageDb();
  rmSync(DATA_DIR, { recursive: true, force: true });
  rmSync(WORKSPACES_DIR, { recursive: true, force: true });
  ensureWorkspace(BOT);
});

describe("an import's set-aside notes", () => {
  it("are kept word for word in one unverified topic per app, without headings, each once", async () => {
    const chunk = "What it remembered:\n## Work\n- Ships the Atlas app on Fridays\n- Prefers pnpm over npm";
    expect(keepImported(BOT, "Grok Bot", [chunk])).toBe(2);
    const topic = readMemoryTopic(BOT, "imported-grok-bot.md")!;
    expect(topic).toContain("title: From Grok Bot");
    expect(topic).toMatch(/- \d{4}-\d{2}-\d{2} · from Grok Bot import, unverified · Ships the Atlas app on Fridays/);
    expect(topic).toContain("Prefers pnpm over npm");
    expect(topic).not.toContain("What it remembered");
    expect(topic).not.toContain("## Work");
    expect(keepImported(BOT, "Grok Bot", [chunk, "- Uses a standing desk"])).toBe(1);
    expect(readMemoryTopic(BOT, "imported-grok-bot.md")!.match(/Ships the Atlas app on Fridays/g)).toHaveLength(1);
    await flushMemoryJournal(BOT);
    const rows = readMemoryJournal(BOT, 10).filter((row) => row.path === "memory/imported-grok-bot.md");
    expect([...new Set(rows.map((row) => row.actor))]).toEqual(["import"]);
  });

  it("an earlier version left waiting for a model are kept the same way, once, and a deleted bot's are dropped", () => {
    const file = join(DATA_DIR, "import-distill.json");
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify({ [BOT]: { from: "Claude", chunks: ["- Left from before"], queuedAt: 5, done: [] }, gone: { from: "Claude", chunks: ["- Lost bot"], queuedAt: 5 } }));
    keepLegacyWaitingImports(DATA_DIR, (id) => id === BOT);
    expect(readMemoryTopic(BOT, "imported-claude.md")).toContain("Left from before");
    expect(existsSync(file)).toBe(false);
    expect(readMemoryTopic("gone", "imported-claude.md")).toBeNull();
  });
});
