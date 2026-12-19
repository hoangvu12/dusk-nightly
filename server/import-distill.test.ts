import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { keepImported, keepLegacyWaitingImports } from "./import-distill.ts";
import { botScope, factsIn } from "./memory-library.ts";
import { closeMessageDb } from "./message-db.ts";
import { WORKSPACES_DIR } from "./workspace.ts";

const BOT = "import-keep";
const held = (botId: string) => factsIn([botScope(botId)], ["quarantine"]).map((fact) => fact.text);

beforeEach(() => {
  closeMessageDb();
  rmSync(DATA_DIR, { recursive: true, force: true });
  rmSync(WORKSPACES_DIR, { recursive: true, force: true });
});

describe("an import's set-aside notes", () => {
  it("are held for review word for word, without headings or labels, each once", () => {
    const chunk = "What it remembered:\n## Work\n- Ships the Atlas app on Fridays\n- Prefers pnpm over npm";
    expect(keepImported(BOT, "Grok Bot", [chunk])).toBe(2);
    expect(held(BOT).sort()).toEqual([expect.stringContaining("Prefers pnpm over npm"), expect.stringContaining("Ships the Atlas app on Fridays")]);
    expect(held(BOT).join("\n")).not.toContain("What it remembered");
    expect(held(BOT).join("\n")).not.toContain("Work");
    expect(keepImported(BOT, "Grok Bot", [chunk, "- Uses a standing desk"])).toBe(1);
    expect(held(BOT).filter((text) => text.includes("Ships the Atlas app on Fridays"))).toHaveLength(1);
    expect(held(BOT)).toHaveLength(3);
    expect(factsIn([botScope(BOT)])).toEqual([]);
  });

  it("an earlier version left waiting for a model are held the same way, once, and a deleted bot's are dropped", () => {
    const file = join(DATA_DIR, "import-distill.json");
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify({ [BOT]: { from: "Claude", chunks: ["- Left from before"], queuedAt: 5, done: [] }, gone: { from: "Claude", chunks: ["- Lost bot"], queuedAt: 5 } }));
    keepLegacyWaitingImports(DATA_DIR, (id) => id === BOT);
    expect(held(BOT)).toEqual([expect.stringContaining("Left from before")]);
    expect(existsSync(file)).toBe(false);
    expect(held("gone")).toEqual([]);
  });
});
