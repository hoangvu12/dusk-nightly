import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { grokBotLink, grokMarketplacePackage, grokRecipeSchema, isGrokAddress, type GrokListing } from "./grok-marketplace.ts";

const recipe = (slug: string) =>
  grokRecipeSchema.parse(JSON.parse(readFileSync(join(import.meta.dirname, "..", "server", "fixtures", "grok-marketplace", `${slug}.json`), "utf8")));
const listing = (slug: string, shareId: string): GrokListing => ({ slug, name: slug, shareId, creator: { name: "Example Creator" }, category: "Personal" });
const ZONE = "Asia/Tokyo";
const body = (skill: string) => skill.replace(/^---\n[\s\S]*?\n---\n/, "").trim();

describe("Grok Bot links", () => {
  it("reads a marketplace page and a grokbot:// share link", () => {
    expect(grokBotLink("https://grok.com/marketplace/bots/inbox-helper")).toEqual({ slug: "inbox-helper" });
    expect(grokBotLink(" https://www.grok.com/marketplace/bots/inbox-helper/ ")).toEqual({ slug: "inbox-helper" });
    expect(grokBotLink("grokbot://app/v1/bot-template?id=SyntheticShareId00001")).toEqual({ shareId: "SyntheticShareId00001" });
  });

  it("refuses other Grok link shapes and leaves every other address to GitHub", () => {
    for (const bad of [
      "http://grok.com/marketplace/bots/inbox-helper",
      "https://grok.com/marketplace/bots/inbox-helper/extra",
      "https://user:pass@grok.com/marketplace/bots/inbox-helper",
      "https://grok.com:8443/marketplace/bots/inbox-helper",
      "grokbot://app/v1/bot-template?id=short",
      "grokbot://app/v1/bot-template?id=SyntheticShareId00001&id=SyntheticShareId00001",
      "grokbot://elsewhere/v1/bot-template?id=SyntheticShareId00001",
    ]) {
      expect(isGrokAddress(bad), bad).toBe(true);
      expect(grokBotLink(bad), bad).toBeNull();
    }
    expect(isGrokAddress("https://github.com/owner/repo")).toBe(false);
    expect(isGrokAddress("not a link")).toBe(false);
  });
});

describe("a marketplace recipe as a package", () => {
  it("brings a bot over 1:1: profile, skills with their text, profile memories, paused routines, plugins as apps", () => {
    const source = recipe("inbox-helper");
    const cronByRoutineIndex = source.routines.map(() => null);
    const { document, review } = grokMarketplacePackage(source, listing("inbox-helper", "SyntheticShareId00001"), { timeZone: ZONE, cronByRoutineIndex });
    const pkg = document.package;
    const agent = pkg.agents[0]!;
    expect(pkg.agents).toHaveLength(1);
    expect(agent).toMatchObject({ name: "Inbox Helper", title: "mail sorter", description: source.profile.description, appearance: { color: "orange" } });
    expect(pkg.author).toEqual({ name: "Example Creator", url: "https://grok.com/marketplace/bots/inbox-helper" });
    expect(agent.skills).toEqual(["inbox-helper-getting-started", "inbox-helper-triage", "draft-replies"]);
    for (const [index, skill] of source.skills.entries()) expect(pkg.skills!.entries[index]!.instructions).toContain(body(skill.content));
    for (const memory of source.memory.filter((entry) => entry.kind === "profile")) expect(agent.seed!.memory["MEMORY.md"]).toContain(memory.content);
    expect(pkg.routines!.map((routine) => [routine.name, routine.enabledAfterInstall, routine.schedule]))
      .toEqual(source.routines.map((routine) => [routine.name, false, { type: "cron", expression: "0 9 * * *", timeZone: ZONE }]));
    expect(pkg.routines!.map((routine) => routine.prompt)).toEqual(source.routines.map((routine) => routine.content));
    expect(pkg.requirements.apps.map((app) => app.label)).toEqual(["Gmail", "Outlook", "Slack"]);
    expect(review).toMatchObject({
      creator: "Example Creator", avatarShape: "tablet", memories: { profile: 4, log: 1 }, plugins: ["Gmail", "Outlook", "Slack"],
      startingSkill: "inbox-helper-getting-started", flaggedSkills: [],
    });
    expect(review.routines.map((routine) => [routine.timing, routine.shipsDisabled])).toEqual([["none", true], ["none", false], ["none", false]]);
  });

  it("schedules routines as written, keeps log memories in one note, names Grok tools, and flags a skill the scan catches", () => {
    const source = recipe("bot-builder");
    const cronByRoutineIndex = [{ expression: "44 8 * * 1-5", timing: "text" as const }, { expression: "49 8 * * 1", timing: "text" as const }];
    const { document, review } = grokMarketplacePackage(source, listing("bot-builder", "SyntheticShareId00002"), { timeZone: ZONE, cronByRoutineIndex });
    const pkg = document.package;
    expect(pkg.routines![0]!.schedule).toEqual({ type: "cron", expression: "44 8 * * 1-5", timeZone: ZONE });
    const seed = pkg.agents[0]!.seed!.memory;
    for (const memory of source.memory.filter((entry) => entry.kind === "log")) {
      expect(seed["memory/grok-bot-log.md"]).toContain(memory.content);
      expect(seed["MEMORY.md"]).not.toContain(memory.content);
    }
    expect(review.memories).toEqual({ profile: 3, log: 2 });
    expect(review.startingSkill).toBe("design-a-bot");
    expect(review.flaggedSkills).toEqual(["quick-setup"]);
    expect(review.toolMentions).toEqual([
      { kind: "skill", name: "design-a-bot", tools: ["CreateAgent"] },
      { kind: "memory", name: "1", tools: ["CreateAgent"] },
    ]);
    expect(pkg.agents[0]!.appearance.color).toBe("pink");
  });
});
