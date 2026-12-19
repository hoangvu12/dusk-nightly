import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-dusk.ts";
import type { WireBot } from "../shared/wire.ts";

it("deletes the memory journal, memory index and library with the bot", async () => {
  const fixture = await launchVerificationServer(process.env, undefined, undefined, undefined, { scripted: true });
  const api = async <T = unknown>(path: string, method = "GET", body?: unknown, status = 200): Promise<T> => {
    const response = await fetch(fixture.info.url + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status, `${method} ${path}`).toBe(status);
    return response.json() as Promise<T>;
  };
  const count = (sql: string, value: string) => {
    const db = new DatabaseSync(join(fixture.info.dataDir, "messages.db"), { readOnly: true });
    try {
      return (db.prepare(sql).get(value) as { n: number }).n;
    } finally {
      db.close();
    }
  };
  const memoryRows = (botId: string) => count("SELECT COUNT(*) AS n FROM memory_files WHERE bot_id = ?", botId);
  const libraryRows = (botId: string) => count("SELECT COUNT(*) AS n FROM library_files WHERE scope = ?", `bot:${botId}`);
  try {
    const { bot } = await api<{ bot: WireBot }>("/api/bots", "POST", { name: "Forgotten" }, 201);
    const { bot: kept } = await api<{ bot: WireBot }>("/api/bots", "POST", { name: "Kept" }, 201);
    await api(`/api/bots/${bot.id}`, "PATCH", { memoryUpkeep: false });
    await api(`/api/bots/${kept.id}`, "PATCH", { memoryUpkeep: false });
    const journalPath = join(fixture.info.dataDir, "memory-journal", `${bot.id}.ndjson`);
    const keptJournal = join(fixture.info.dataDir, "memory-journal", `${kept.id}.ndjson`);
    mkdirSync(join(fixture.info.dataDir, "memory-journal"), { recursive: true });
    for (const [id, text, journal] of [[bot.id, "vendor list\n", journalPath], [kept.id, "other notes\n", keptJournal]] as const) {
      mkdirSync(join(fixture.info.dataDir, "workspaces", id, "memory"), { recursive: true });
      writeFileSync(join(fixture.info.dataDir, "workspaces", id, "memory", "notes.md"), text);
      writeFileSync(journal, `${JSON.stringify({ id: `${id}-1`, botId: id, at: Date.now(), path: "memory/notes.md", kind: "created", actor: "bot", via: "turn" })}\n`);
    }
    const db = new DatabaseSync(join(fixture.info.dataDir, "messages.db"));
    try {
      for (const id of [bot.id, kept.id]) db.prepare("INSERT INTO memory_files (bot_id, path, text, mtime_ms, bytes) VALUES (?, 'memory/notes.md', 'notes', 1, 5)").run(id);
    } finally {
      db.close();
    }
    for (const id of [bot.id, kept.id]) await api(`/api/bots/${id}/library/facts`, "POST", { type: "workstream", fact: "Acme pays on the 5th.", meta: { name: "Acme" } });
    const keptRows = memoryRows(kept.id);

    expect(await api(`/api/bots/${bot.id}`, "DELETE")).toEqual({ ok: true });

    expect(existsSync(journalPath)).toBe(false);
    expect(memoryRows(bot.id)).toBe(0);
    expect(existsSync(keptJournal)).toBe(true);
    expect(memoryRows(kept.id)).toBe(keptRows);
    expect(libraryRows(bot.id)).toBe(0);
    expect((await api<{ facts: Array<{ text: string }> }>(`/api/bots/${kept.id}/library`)).facts.map((fact) => fact.text)).toEqual(["Acme pays on the 5th."]);
  } finally {
    await fixture.close();
  }
}, 90_000);
