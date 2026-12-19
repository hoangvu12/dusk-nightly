import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

let home: string;

async function storeAt(dir?: string) {
  home = dir ?? mkdtempSync(join(tmpdir(), "dusk-team-bots-"));
  vi.resetModules();
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const { Store } = await import("./store.ts");
  return new Store(() => ({ instanceId: "claude", model: "m" }));
}

afterEach(async () => {
  const { closeMessageDb } = await import("./message-db.ts");
  closeMessageDb();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("Team Bots in rooms", () => {
  it("seats a clean Team Bot copy when a personal bot joins a room, and reuses it in the next room", async () => {
    const store = await storeAt();
    const nova = store.createBot({ name: "Nova", soul: "Be brief." });
    store.patchBot(nova.id, { composio: true, browserProfile: "personal", readsOtherChats: true });
    const room = store.createGroup("Launch", [nova.id]);
    const [memberId] = room.memberIds;
    const team = store.bot(memberId!)!;

    expect(team.id).not.toBe(nova.id);
    expect(team).toMatchObject({ name: "Nova", soul: "Be brief.", teamBot: true, teamCopyOf: nova.id, composio: false, readsOtherChats: false });
    expect(team.browserProfile).toBeUndefined();
    expect(store.createGroup("Ops", [nova.id, team.id]).memberIds).toEqual([team.id]);
    expect(store.createGroup("pair", [nova.id], true).memberIds).toEqual([nova.id]);
  });

  it("moves an existing room to a Team Bot copy on load, keeping its history and authors", async () => {
    const first = await storeAt();
    const nova = first.createBot({ name: "Nova" });
    const room = first.createGroup("Launch", [nova.id]);
    first.appendMessage(room.threadId, { role: "bot", kind: "text", text: "Done.", from: { botId: nova.id, name: "Nova", color: nova.color } });
    const { DATA_DIR } = await import("./config.ts");
    const rewrite = <T,>(file: string, change: (records: T[]) => T[]) =>
      writeFileSync(join(DATA_DIR, file), JSON.stringify(change(JSON.parse(readFileSync(join(DATA_DIR, file), "utf8")) as T[])));
    rewrite<{ id: string; teamBot?: true }>("bots.json", (bots) => bots.filter((bot) => !bot.teamBot));
    rewrite<{ id: string; memberIds: string[] }>("groups.json", (groups) => groups.map((group) => ({ ...group, memberIds: [nova.id] })));
    const { closeMessageDb } = await import("./message-db.ts");
    closeMessageDb();

    const reopened = await storeAt(home);
    const [memberId] = reopened.group(room.id)!.memberIds;

    expect(reopened.bot(memberId!)).toMatchObject({ name: "Nova", teamBot: true, teamCopyOf: nova.id });
    expect(reopened.messagesFor(room.threadId).map((message) => [message.text, message.from?.botId])).toEqual([["Done.", nova.id]]);
  });
});
