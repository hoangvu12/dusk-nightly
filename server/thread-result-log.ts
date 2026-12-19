import type { DatabaseSync } from "node:sqlite";

export function ensureThreadResultLog(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS thread_results (
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      parent_thread TEXT NOT NULL,
      ok INTEGER NOT NULL,
      result TEXT NOT NULL,
      origin TEXT,
      at INTEGER NOT NULL,
      delivered_at INTEGER,
      PRIMARY KEY (thread_id, message_id)
    );
    CREATE INDEX IF NOT EXISTS thread_results_undelivered ON thread_results(at) WHERE delivered_at IS NULL;
  `);
}
