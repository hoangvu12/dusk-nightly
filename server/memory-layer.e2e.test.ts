// The model steps are scripted with FAKE_CLAUDE_TEXT_ROUTES, so this proves the plumbing, not a model's judgement.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlDusk } from "../scripts/control-dusk.ts";
import type { WireBot } from "../shared/wire.ts";
import { TIDY_MARKER } from "./memory-tidy.ts";

it("recalls and tidies a bot's memory, and a finished turn writes nothing to it", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "dusk-memory-layer-"));
  const routes = join(scratch, "routes.json");
  const prompts = join(scratch, "prompts.jsonl");
  const future = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  writeFileSync(routes, JSON.stringify({
    [TIDY_MARKER]: '{"pairs": []}',
  }));
  const fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_TEXT_ROUTES: routes, FAKE_CLAUDE_PROMPTS: prompts });
  const control = (...args: string[]) => runControlDusk([...args, "--url", fixture.info.url]);
  const api = async <T = any>(path: string, method = "GET", body?: unknown, status = 200): Promise<T> => {
    const response = await fetch(fixture.info.url + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status, `${method} ${path}`).toBe(status);
    return response.json() as Promise<T>;
  };
  const turn = async (botId: string, threadId: string, text: string) => {
    await control("send", "--bot", botId, "--task", threadId, "--text", text);
    expect(await control("wait", "--bot", botId, "--task", threadId, "--timeout", "30")).toMatchObject({ status: "settled" });
  };
  const sentSince = (count: number) => readFileSync(prompts, "utf8").trim().split("\n").slice(count).join("\n");
  const sentCount = () => { try { return readFileSync(prompts, "utf8").trim().split("\n").filter(Boolean).length; } catch { return 0; } };
  const memoryFile = async (botId: string, path = "MEMORY.md") => (await api<{ text: string; hash: string }>(`/api/bots/${botId}/memory/file?path=${encodeURIComponent(path)}`));
  try {
    const { bot } = await api<{ bot: WireBot }>("/api/bots", "POST", { name: "Memo" }, 201);
    // upkeep is on for a new bot; switched off here so the read side is tested alone
    expect(await api(`/api/bots/${bot.id}/memory/upkeep`)).toMatchObject({ enabled: true });
    await api(`/api/bots/${bot.id}`, "PATCH", { memoryUpkeep: false });

    await api(`/api/bots/${bot.id}/memory/file`, "PUT", { path: "memory/dining.md", text: "---\ntitle: Dining\naliases: [food, restaurants, lunch]\n---\n- Loves pasta, hates olives\n" });
    const preview = JSON.stringify(await api(`/api/bots/${bot.id}/system-prompt`));
    expect(preview).toContain("memory/dining.md: Dining (also: food, restaurants, lunch)");
    let before = sentCount();
    await turn(bot.id, bot.threadId, "Can you suggest some restaurants for Friday?");
    expect(sentSince(before)).toContain("Recalled for this message");
    expect(sentSince(before)).toContain("Loves pasta, hates olives");

    await turn(bot.id, bot.threadId, "Note for later: the project codename is Bluebird.");
    const created = await api<any>(`/api/bots/${bot.id}/tasks`, "POST", { title: "New chat" }, 201);
    const second: string = created.task?.threadId ?? created.threadId;
    before = sentCount();
    await turn(bot.id, second, "What was the project codename again?");
    expect(sentSince(before)).toContain("Bluebird");
    expect(sentSince(before)).toMatch(/your main chat|chat \\"[^"\\]+\\"/);

    await api(`/api/bots/${bot.id}`, "PATCH", { memoryEnabled: false });
    before = sentCount();
    await turn(bot.id, second, "Can you suggest some restaurants for Friday?");
    expect(sentSince(before)).not.toContain("Recalled for this message");
    expect(JSON.stringify(await api(`/api/bots/${bot.id}/system-prompt`))).not.toContain("memory/dining.md");
    await api(`/api/bots/${bot.id}`, "PATCH", { memoryEnabled: true });

    const index = await memoryFile(bot.id);
    await api(`/api/bots/${bot.id}/memory/file`, "PUT", {
      path: "MEMORY.md",
      text: `${index.text}\n- 2026-01-01 · Dentist appointment on Monday · until 2026-01-05\n- 2026-01-01 · Prefers short replies\n- 2026-01-01 · Works from the Pune office\n`,
      expectedHash: index.hash,
    });
    const withExpired = JSON.stringify(await api(`/api/bots/${bot.id}/system-prompt`));
    expect(withExpired).not.toContain("Dentist appointment on Monday");
    expect(withExpired).toContain("Prefers short replies");

    await api(`/api/bots/${bot.id}/memory/tidy`, "POST", undefined, 409);
    await api(`/api/bots/${bot.id}`, "PATCH", { memoryUpkeep: true });
    const untouched = await memoryFile(bot.id);
    const journalBefore = await api(`/api/bots/${bot.id}/memory/journal`);
    await turn(bot.id, bot.threadId, "Just so you know, I'm vegetarian and I have exams this weekend. The account balance is -10.");
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect((await memoryFile(bot.id)).text).toBe(untouched.text);
    expect(await api(`/api/bots/${bot.id}/memory/journal`)).toEqual(journalBefore);
    expect((await api("/api/profile/learned")).learned).toEqual([]);

    await api(`/api/bots/${bot.id}/memory/file`, "PUT", {
      path: "MEMORY.md",
      text: `${untouched.text.replace(/\n*$/, "\n")}- 2026-01-02 · The account balance is -10\n- 2026-01-03 · The person has exams this weekend · until ${future}\n- 2026-01-04 · The account balance is 10\n`,
      expectedHash: untouched.hash,
    });
    const current = (await memoryFile(bot.id)).text.split("\n").filter((line) => /^- \d{4}/.test(line));
    const minus = current.findIndex((line) => line.includes("balance is -10"));
    const plus = current.findIndex((line) => line.includes("balance is 10"));
    expect(current.length).toBeGreaterThanOrEqual(5);
    const live = current.filter((line) => !line.includes("Dentist"));
    writeFileSync(routes, JSON.stringify({ [TIDY_MARKER]: JSON.stringify({ pairs: [{ a: live.indexOf(current[minus]!), b: live.indexOf(current[plus]!), keep: "b" }] }) }));
    const { report } = await api<{ report: { expired: number; superseded: number; contradictionsChecked: boolean } }>(`/api/bots/${bot.id}/memory/tidy`, "POST");
    expect(report).toMatchObject({ expired: 1, superseded: 1, contradictionsChecked: true });
    const tidied = (await memoryFile(bot.id)).text;
    expect(tidied).toMatch(/~~The account balance is -10~~ · superseded \d{4}-\d{2}-\d{2}/);
    expect(tidied).not.toContain("Dentist appointment");
    expect((await memoryFile(bot.id, "memory/archive.md")).text).toContain("Dentist appointment on Monday · until 2026-01-05 · expired");
    const status = await api(`/api/bots/${bot.id}/memory/upkeep`);
    expect(status).toMatchObject({ enabled: true, modelSteps: true, lastTidy: { expired: 1, superseded: 1 } });

    const rows = await api<{ entries: Array<{ id: string; actor: string; via: string; path: string }> }>(`/api/bots/${bot.id}/memory/journal`);
    const tidyRow = rows.entries.find((row) => row.actor === "upkeep" && row.via === "tidy" && row.path === "MEMORY.md")!;
    await api(`/api/bots/${bot.id}/memory/journal/${tidyRow.id}/revert`, "POST");
    expect((await memoryFile(bot.id)).text).toContain("Dentist appointment on Monday");
  } finally {
    await fixture.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}, 180_000);
