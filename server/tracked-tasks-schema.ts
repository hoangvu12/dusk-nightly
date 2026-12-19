import type { DatabaseSync } from "node:sqlite";

export function ensureTrackedTasks(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tracked_task_counters (
      bot_id TEXT PRIMARY KEY,
      prefix TEXT NOT NULL,
      next INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tracked_tasks (
      bot_id TEXT NOT NULL,
      key TEXT NOT NULL,
      seq INTEGER NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      owner TEXT NOT NULL,
      status TEXT NOT NULL,
      version INTEGER NOT NULL,
      editor TEXT NOT NULL,
      origin_thread TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      pending TEXT,
      prior_status TEXT,
      worker_thread TEXT,
      worker_attempt INTEGER NOT NULL DEFAULT 0,
      archived_at INTEGER,
      PRIMARY KEY (bot_id, key)
    );
    CREATE INDEX IF NOT EXISTS tracked_tasks_updated ON tracked_tasks(bot_id, updated_at);
    CREATE UNIQUE INDEX IF NOT EXISTS tracked_tasks_worker ON tracked_tasks(worker_thread) WHERE worker_thread IS NOT NULL;
    CREATE TABLE IF NOT EXISTS tracked_task_revisions (
      bot_id TEXT NOT NULL,
      key TEXT NOT NULL,
      version INTEGER NOT NULL,
      fields TEXT NOT NULL,
      editor TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (bot_id, key, version)
    );
    CREATE TABLE IF NOT EXISTS tracked_task_links (
      bot_id TEXT NOT NULL,
      key TEXT NOT NULL,
      kind TEXT NOT NULL,
      url TEXT NOT NULL,
      label TEXT,
      PRIMARY KEY (bot_id, key, url)
    );
    CREATE TABLE IF NOT EXISTS tracked_task_messages (
      bot_id TEXT NOT NULL,
      key TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      PRIMARY KEY (bot_id, key, thread_id, message_id)
    );
  `);
}
