import { z } from "zod";

import { conversationsDb, transaction } from "./message-db.ts";

const text = z.string().max(100_000);
const id = z.string().min(1).max(200);
const time = z.number().int().nonnegative();
const status = z.enum(["queued", "started", "review", "done", "canceled"]);

const ledgerSchema = z.object({
  counter: z.object({ prefix: z.string().regex(/^[A-Z]{1,8}$/u), next: z.number().int().positive() }).strict().nullable(),
  tasks: z.array(z.object({
    key: id, seq: z.number().int().positive(), title: text, body: text, owner: id, status, version: z.number().int().positive(), editor: id,
    origin_thread: id, created_at: time, updated_at: time, pending: z.enum(["created", "returned"]).nullable(), prior_status: status.nullable(),
    worker_thread: id.nullable(), worker_attempt: z.number().int().nonnegative(), archived_at: time.nullable(),
  }).strict()).max(20_000),
  revisions: z.array(z.object({ key: id, version: z.number().int().positive(), fields: z.string().max(400), editor: id, at: time }).strict()).max(200_000),
  links: z.array(z.object({ key: id, kind: z.enum(["pr", "url"]), url: z.string().max(4000), label: z.string().max(400).nullable() }).strict()).max(100_000),
  messages: z.array(z.object({ key: id, thread_id: id, message_id: id }).strict()).max(200_000),
}).strict();

export type BotLedger = z.infer<typeof ledgerSchema>;

const TABLES = { tasks: "tracked_tasks", revisions: "tracked_task_revisions", links: "tracked_task_links", messages: "tracked_task_messages" } as const;
const ORDER = { tasks: "seq", revisions: "key, version", links: "key, url", messages: "key, thread_id, message_id" } as const;
const KEYS = Object.keys(TABLES) as Array<keyof typeof TABLES>;

const db = () => conversationsDb();
const withoutBot = ({ bot_id: _bot, ...row }: Record<string, unknown>) => row;

export function exportBotLedger(botId: string): BotLedger | null {
  const tasks = db().prepare(`SELECT * FROM tracked_tasks WHERE bot_id = ? ORDER BY ${ORDER.tasks}`).all(botId);
  if (!tasks.length) return null;
  const counter = db().prepare("SELECT prefix, next FROM tracked_task_counters WHERE bot_id = ?").get(botId) as BotLedger["counter"] | undefined;
  const rows = (name: keyof typeof TABLES) => db().prepare(`SELECT * FROM ${TABLES[name]} WHERE bot_id = ? ORDER BY ${ORDER[name]}`).all(botId).map(withoutBot);
  return { counter: counter ? { prefix: counter.prefix, next: counter.next } : null, ...Object.fromEntries(KEYS.map((name) => [name, rows(name)])) } as BotLedger;
}

export function mergeBotLedger(botId: string, raw: unknown): boolean {
  const parsed = ledgerSchema.safeParse(raw);
  if (!parsed.success) return false;
  const ledger = parsed.data;
  transaction(() => {
    const heldVersion = db().prepare("SELECT version FROM tracked_tasks WHERE bot_id = ? AND key = ?");
    const newerThanHeld = (task: BotLedger["tasks"][number]) => ((heldVersion.get(botId, task.key) as { version: number } | undefined)?.version ?? 0) < task.version;
    const arriving = new Set(ledger.tasks.filter(newerThanHeld).map((task) => task.key));
    for (const key of arriving) db().prepare("DELETE FROM tracked_task_links WHERE bot_id = ? AND key = ?").run(botId, key);
    for (const name of KEYS) {
      for (const row of ledger[name]) {
        if ((name === "tasks" || name === "links") && !arriving.has(row.key)) continue;
        const columns = ["bot_id", ...Object.keys(row)];
        db().prepare(`INSERT OR ${name === "tasks" ? "REPLACE" : "IGNORE"} INTO ${TABLES[name]} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
          .run(botId, ...(Object.values(row) as Array<string | number | null>));
      }
    }
    if (ledger.counter) {
      db().prepare(`INSERT INTO tracked_task_counters (bot_id, prefix, next) VALUES (?, ?, ?)
        ON CONFLICT(bot_id) DO UPDATE SET next = MAX(next, excluded.next)`).run(botId, ledger.counter.prefix, ledger.counter.next);
    }
  });
  return true;
}
