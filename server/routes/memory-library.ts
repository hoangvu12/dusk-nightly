import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  botScope, factsIn, personForgets, keepQuarantined, libraryGeneration, recallFacts, restoreFact, scopeReport, userScope,
  type LibraryFact, type Scope,
} from "../memory-library.ts";
import { importDistillBody, keepImported } from "../import-distill.ts";
import { applyLibraryImport, backupSealer, importMemoryText, planLibraryImport, restoreLegacy } from "../memory-library-import.ts";
import { memoryUpdate } from "../memory-library-tools.ts";
import type { LibraryDigest } from "../memory-digests.ts";
import type { ImportReport } from "../memory-library-import.ts";
import type { LibraryFactView, LibraryView } from "../../shared/memory-library.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface MemoryLibraryRouteDeps {
  dataDir: string;
  bot(id: string): { id: string; name: string } | null | undefined;
  owner(): string | null;
  aboutMe: { read(): string; write(text: string): void };
  digests(scope: Scope, period: LibraryDigest["period"]): LibraryDigest[];
  today(): string;
  changed(botId: string): void;
}

const UNDO_FOR_MS = 10 * 60_000;
const noteBody = z.object({ path: z.string().regex(/^(?:MEMORY\.md|memory\/[\w.-]{1,80}\.md)$/), text: z.string().max(200_000) }).strict();

const view = (fact: LibraryFact): LibraryFactView => ({
  id: fact.id, path: fact.path, type: fact.type, kind: fact.kind, name: fact.name, text: fact.text, learnedAt: fact.learnedAt,
  writerName: fact.writerName, state: fact.state,
});

function report(scope: Scope): { imported: ImportReport | null; rolledBack: boolean } {
  const saved = scopeReport(scope) as (ImportReport & { rolledBack?: boolean }) | null;
  return { imported: saved && !saved.rolledBack ? saved : null, rolledBack: saved?.rolledBack === true };
}

export function createMemoryLibraryRoutes(deps: MemoryLibraryRouteDeps): RouteHandler {
  const sealer = backupSealer(deps.dataDir);
  const removed = new Map<string, { botId: string; fact: LibraryFact; until: number }>();
  return async ({ res, url, path, method, json, readBody, req }) => {
    const m = /^\/api\/bots\/([\w-]+)\/library(?:\/(facts|search|rollback|import|digests|undo|notes|held)(?:\/([\w-]+)(?:\/(keep))?)?)?$/.exec(path);
    if (!m) {
      if (path === "/api/profile/library/rollback" && method === "POST") {
        const owner = deps.owner();
        if (!owner) return json(res, 404, { error: "There is no shared profile on this server." });
        const restored = restoreLegacy(userScope(owner), { dataDir: deps.dataDir, sealer, aboutMe: deps.aboutMe });
        return restored.ok ? json(res, 200, restored) : json(res, 409, { error: restored.error });
      }
      return PASS;
    }
    const bot = deps.bot(m[1]!);
    if (!bot) return json(res, 404, { error: "no such bot" });
    const owner = deps.owner();
    const mine = botScope(bot.id);
    const scopes: Scope[] = owner ? [mine, userScope(owner)] : [mine];
    const [, , section, id, keep] = m;
    if (!section && method === "GET") {
      const body: LibraryView = {
        facts: factsIn([mine]).map(view),
        shared: owner ? factsIn([userScope(owner)]).map(view) : [],
        review: factsIn(scopes, ["quarantine"]).map(view),
        ...report(mine),
      };
      return json(res, 200, body);
    }
    if (section === "search" && method === "GET") {
      const limit = url.searchParams.get("limit");
      const found = recallFacts(scopes, {
        ...Object.fromEntries((["query", "path", "within"] as const).flatMap((key) => url.searchParams.get(key) ? [[key, url.searchParams.get(key)!]] : [])),
        ...(limit ? { limit: Number(limit) } : {}),
      });
      return "error" in found ? json(res, 400, { error: found.error }) : json(res, 200, { facts: found.facts.map(view), mode: found.mode });
    }
    if (section === "facts" && !id && method === "POST") {
      const body = await readBody(req, 16_384);
      const shared = body?.type === "user_profile";
      if (shared && !owner) return json(res, 404, { error: "There is no shared profile on this server." });
      const result = memoryUpdate({ scope: mine, shared: owner ? userScope(owner) : mine, writer: { id: "", name: "" }, trust: { from: "person" }, personMessageId: "panel", profileWrites: true },
        { ...(body && typeof body === "object" ? body : {}), action: "write" });
      if (result.ok) deps.changed(bot.id);
      return result.ok ? json(res, 200, result) : json(res, 400, { error: result.error });
    }
    if (section === "facts" && id && keep && method === "POST") {
      const kept = keepQuarantined(scopes, id);
      if (kept) deps.changed(bot.id);
      return kept ? json(res, 200, { fact: view(kept) }) : json(res, 404, { error: "That line is no longer waiting for review." });
    }
    if (section === "facts" && id && !keep && method === "DELETE") {
      const gone = personForgets(scopes, id);
      if (!gone) return json(res, 404, { error: "That fact was already removed." });
      deps.changed(bot.id);
      const now = Date.now();
      for (const [key, held] of removed) if (held.until < now) removed.delete(key);
      const undo = randomUUID();
      removed.set(undo, { botId: bot.id, fact: gone, until: now + UNDO_FOR_MS });
      return json(res, 200, { fact: view(gone), undo });
    }
    if (section === "undo" && id && method === "POST") {
      const held = removed.get(id);
      if (!held || held.botId !== bot.id || held.until < Date.now()) return json(res, 404, { error: "It is too late to undo that." });
      removed.delete(id);
      const back = restoreFact(held.fact);
      deps.changed(bot.id);
      return json(res, 200, { fact: { ...view(held.fact), id: back.id || held.fact.id } });
    }
    if (section === "notes" && !id && method === "POST") {
      const parsed = noteBody.safeParse(await readBody(req, 256 * 1024));
      if (!parsed.success) return json(res, 400, { error: "body is { path: MEMORY.md or memory/<name>.md, text }" });
      const added = importMemoryText(bot.id, parsed.data.path, parsed.data.text, deps.today());
      if (added) deps.changed(bot.id);
      return json(res, 200, { added });
    }
    if (section === "held" && !id && method === "POST") {
      const parsed = importDistillBody.safeParse(await readBody(req, 64 * 1024));
      if (!parsed.success) return json(res, 400, { error: "body is { from, chunks }" });
      const added = keepImported(bot.id, parsed.data.from, parsed.data.chunks);
      if (added) deps.changed(bot.id);
      return json(res, 200, { added });
    }
    if (section === "digests" && method === "GET") {
      const period = url.searchParams.get("period") ?? "day";
      if (period !== "day" && period !== "week" && period !== "month") return json(res, 400, { error: "period is day, week or month" });
      return json(res, 200, { digests: deps.digests(mine, period) });
    }
    if (section === "rollback" && method === "POST") {
      const restored = restoreLegacy(mine, { dataDir: deps.dataDir, sealer });
      if (restored.ok) deps.changed(bot.id);
      return restored.ok ? json(res, 200, restored) : json(res, 409, { error: restored.error });
    }
    if (section === "import" && method === "POST") {
      if (libraryGeneration(mine) === "library") return json(res, 409, { error: "This memory is already in the library." });
      const applied = applyLibraryImport(planLibraryImport(bot.id, deps.today()), { dataDir: deps.dataDir, sealer });
      if (applied.ok) deps.changed(bot.id);
      return applied.ok ? json(res, 200, { imported: applied.report }) : json(res, 409, { error: applied.error });
    }
    return json(res, 405, { error: "method not allowed" });
  };
}
