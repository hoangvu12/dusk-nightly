import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import en from "../src/locales/en.json" with { type: "json" };
import type { AppConfig } from "./config.ts";
import { createSkillsLibraryHost } from "./host/skills-library.ts";
import { loadBundledSkills, selectBundledSkills } from "./skill-library.ts";
import type { BotRecord, Store } from "./store.ts";
import { workspaceDir } from "./workspace.ts";

const bundled = loadBundledSkills(join(import.meta.dirname, "..", "skills"));
const bot = { id: "dusk-app-reader", threadId: "dusk-app-reader-thread", name: "Ledger", modelSelection: { instanceId: "api" } } as unknown as BotRecord;
afterEach(() => rmSync(workspaceDir(bot.id), { recursive: true, force: true }));

describe("the dusk-app map", () => {
  it("opens by its name through read_skill and rides no turn by the words of a how-to question", async () => {
    const reading = createSkillsLibraryHost({
      store: { bot: () => undefined, messagesFor: () => [], taskByThread: () => undefined } as unknown as Store,
      cfg: {} as AppConfig,
      claudeUserSkills: () => false,
      appendSkillRequestCard: () => ({ requestId: "", summary: "" }),
      bundled: () => bundled,
    });
    const read = await reading.readSkillTool(bot, bot.threadId, { name: "dusk-app" });
    expect(read.isError).toBeUndefined();
    expect(read.text).toContain("name: dusk-app");
    expect(read.text).toContain(`"Where bots work"`);
    for (const ask of ["How do I add a computer in dusk?", "where do I change my bot's model in the app", "how do I connect Slack in settings"]) {
      expect(selectBundledSkills(ask, [], bundled).map(({ manifest }) => manifest.id), ask).not.toContain("dusk-app");
    }
  });

  it("quotes only labels the English app shows", () => {
    const shown = new Set<string>(Object.values(en));
    const map = bundled.find(({ manifest }) => manifest.id === "dusk-app")!;
    const labels = [...map.instructions.split(/^---$/m)[2]!.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
    expect(labels.length).toBeGreaterThan(100);
    expect(labels.filter((label) => !shown.has(label))).toEqual([]);
  });
});
