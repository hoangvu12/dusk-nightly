import { conversationsDb, transaction } from "./message-db.ts";

export type TrackedStatus = "queued" | "started" | "review" | "done" | "canceled";
export type StatusCategory = "unstarted" | "started" | "review" | "completed" | "canceled";
type Pending = "created" | "returned";

export const WRITABLE_STATUSES: Readonly<Record<string, TrackedStatus>> = { done: "done", "for-review": "review", queued: "queued", canceled: "canceled" };
const CATEGORY_STATUS: Readonly<Record<StatusCategory, TrackedStatus>> = { unstarted: "queued", started: "started", review: "review", completed: "done", canceled: "canceled" };
export const STATUS_LABEL: Readonly<Record<TrackedStatus, string>> = { queued: "queued", started: "in progress", review: "for review", done: "done", canceled: "canceled" };
const CLOSED: ReadonlySet<TrackedStatus> = new Set(["done", "canceled"]);
const CLOSED_PAGE = 100;
const MAX_BODIES = 5;
const MAX_TITLE = 120;
const MAX_BODY = 50_000;

export interface TrackedLink { kind: "pr" | "url"; url: string; label?: string }
export interface MessageAddress { threadId: string; messageId: string }

export interface TrackedTask {
  key: string;
  title: string;
  body: string;
  owner: string;
  status: TrackedStatus;
  version: number;
  editor: string;
  originThread: string;
  createdAt: number;
  updatedAt: number;
  workerThread?: string;
  archivedAt?: number;
  links: TrackedLink[];
  messages: MessageAddress[];
}

export interface LedgerContext {
  botId: string;
  prefixFrom: string;
  editor: string;
  threadId: string;
  latestRequest?: string;
  mayOwn(botId: string): boolean;
}

interface Row {
  key: string; title: string; body: string; owner: string; status: TrackedStatus; version: number; editor: string; origin_thread: string;
  created_at: number; updated_at: number; worker_thread: string | null; archived_at: number | null; pending: Pending | null; prior_status: TrackedStatus | null;
}

export const firstLine = (body: string): string => body.split("\n").map((line) => line.trim()).find(Boolean)?.slice(0, 200) ?? "";
export const isClosed = (status: TrackedStatus): boolean => CLOSED.has(status);

const db = () => conversationsDb();
const failed = <T>(errors: string[], message: string, fallback: T): T => {
  errors.push(message);
  return fallback;
};
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function rowOf(botId: string, key: string): Row | undefined {
  return db().prepare("SELECT * FROM tracked_tasks WHERE bot_id = ? AND key = ?").get(botId, key) as Row | undefined;
}

function hydrate(botId: string, row: Row): TrackedTask {
  const links = db().prepare("SELECT kind, url, label FROM tracked_task_links WHERE bot_id = ? AND key = ? ORDER BY rowid").all(botId, row.key) as Array<{ kind: TrackedLink["kind"]; url: string; label: string | null }>;
  const messages = db().prepare("SELECT thread_id, message_id FROM tracked_task_messages WHERE bot_id = ? AND key = ? ORDER BY rowid").all(botId, row.key) as Array<{ thread_id: string; message_id: string }>;
  return {
    key: row.key, title: row.title, body: row.body, owner: row.owner, status: row.status, version: row.version, editor: row.editor, originThread: row.origin_thread,
    createdAt: row.created_at, updatedAt: row.updated_at,
    ...(row.worker_thread ? { workerThread: row.worker_thread } : {}), ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
    links: links.map((link) => ({ kind: link.kind, url: link.url, ...(link.label ? { label: link.label } : {}) })),
    messages: messages.map((message) => ({ threadId: message.thread_id, messageId: message.message_id })),
  };
}

export function trackedTask(botId: string, key: string): TrackedTask | undefined {
  const row = rowOf(botId, key);
  return row && hydrate(botId, row);
}

export function taskForWorker(threadId: string): { botId: string; task: TrackedTask } | undefined {
  const row = db().prepare("SELECT bot_id, * FROM tracked_tasks WHERE worker_thread = ?").get(threadId) as (Row & { bot_id: string }) | undefined;
  return row && { botId: row.bot_id, task: hydrate(row.bot_id, row) };
}

export function botTasks(botId: string): TrackedTask[] {
  return (db().prepare("SELECT * FROM tracked_tasks WHERE bot_id = ? ORDER BY updated_at DESC").all(botId) as unknown as Row[]).map((row) => hydrate(botId, row));
}

function text(value: unknown, field: string, errors: string[], max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) return void errors.push(`${field} must be a non-empty string`);
  if (value.length > max) return void errors.push(`${field} is longer than ${max} characters`);
  return value.trim();
}

function owner(value: unknown, field: string, context: LedgerContext, errors: string[]): string | undefined {
  if (value === undefined || value === "me") return value === undefined ? undefined : context.botId;
  if (value === "unowned") return "";
  if (typeof value === "string" && (value === context.botId || context.mayOwn(value))) return value;
  errors.push(`${field} must be "me", "unowned" or a member id from list_tracked_tasks`);
  return undefined;
}

function links(value: unknown, field: string, errors: string[]): TrackedLink[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return void errors.push(`${field} must be a list`);
  return value.flatMap((link, index) => {
    const at = `${field}[${index}]`;
    const raw = record(link) ? (typeof link.pr_url === "string" ? link.pr_url : record(link.url) && typeof link.url.url === "string" ? link.url.url : undefined) : undefined;
    const url = raw && URL.canParse(raw) ? new URL(raw) : undefined;
    if (!record(link) || !url || !/^https?:$/.test(url.protocol)) return failed(errors, `${at} must be { pr_url } or { url: { url, label? } } with an http(s) address`, []);
    const label = record(link.url) && typeof link.url.label === "string" && link.url.label.trim() ? link.url.label.trim().slice(0, 120) : undefined;
    return [{ kind: typeof link.pr_url === "string" ? "pr" as const : "url" as const, url: url.href, ...(label ? { label } : {}) }];
  });
}

function addresses(value: unknown, field: string, context: LedgerContext, errors: string[]): MessageAddress[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return void errors.push(`${field} must be a list of message ids`);
  return value.flatMap((entry, index) => {
    if (typeof entry !== "string" || !entry.trim()) return failed(errors, `${field}[${index}] must be a message id`, []);
    return [{ threadId: context.threadId, messageId: entry.trim() }];
  });
}

function nextKey(botId: string, prefixFrom: string): string {
  const counter = db().prepare("SELECT prefix, next FROM tracked_task_counters WHERE bot_id = ?").get(botId) as { prefix: string; next: number } | undefined;
  const prefix = counter?.prefix ?? (prefixFrom.replace(/[^a-z]/gi, "").slice(0, 3).toUpperCase() || "T");
  const next = counter?.next ?? 1;
  db().prepare("INSERT INTO tracked_task_counters (bot_id, prefix, next) VALUES (?, ?, ?) ON CONFLICT(bot_id) DO UPDATE SET next = excluded.next").run(botId, prefix, next + 1);
  return `${prefix}-${next}`;
}

function writeLinks(botId: string, key: string, add: readonly TrackedLink[], remove: readonly string[] = []): void {
  for (const url of remove) db().prepare("DELETE FROM tracked_task_links WHERE bot_id = ? AND key = ? AND url = ?").run(botId, key, url);
  for (const link of add) db().prepare("INSERT INTO tracked_task_links (bot_id, key, kind, url, label) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET kind = excluded.kind, label = excluded.label").run(botId, key, link.kind, link.url, link.label ?? null);
}

function writeMessages(botId: string, key: string, add: readonly MessageAddress[]): void {
  for (const address of add) db().prepare("INSERT OR IGNORE INTO tracked_task_messages (bot_id, key, thread_id, message_id) VALUES (?, ?, ?, ?)").run(botId, key, address.threadId, address.messageId);
}

function revise(botId: string, key: string, version: number, fields: readonly string[], editor: string, at: number): void {
  db().prepare("INSERT INTO tracked_task_revisions (bot_id, key, version, fields, editor, at) VALUES (?, ?, ?, ?, ?, ?)").run(botId, key, version, fields.join(","), editor, at);
}

export type LedgerResult = { ok: true; tasks: TrackedTask[] } | { ok: false; errors: string[]; conflicts?: TrackedTask[] };

export function createTrackedTasks(context: LedgerContext, input: unknown): LedgerResult {
  const errors: string[] = [];
  if (!Array.isArray(input) || !input.length) return { ok: false, errors: ["tasks must be a non-empty list"] };
  const parsed = input.map((entry, index) => {
    const at = `tasks[${index}]`;
    if (!record(entry)) return void errors.push(`${at} must be an object`);
    const title = text(entry.title, `${at}.title`, errors, MAX_TITLE);
    if (entry.title === undefined) errors.push(`${at}.title is required`);
    const body = entry.body === undefined ? "" : text(entry.body, `${at}.body`, errors, MAX_BODY) ?? "";
    const messages = addresses(entry.messages, `${at}.messages`, context, errors) ?? (context.latestRequest ? [{ threadId: context.threadId, messageId: context.latestRequest }] : []);
    return { title: title ?? "", body, owner: owner(entry.owner, `${at}.owner`, context, errors) ?? context.botId, links: links(entry.links, `${at}.links`, errors) ?? [], messages };
  });
  if (errors.length) return { ok: false, errors };
  const at = Date.now();
  return { ok: true, tasks: transaction(() => parsed.map((task) => {
    if (!task) throw new Error("unreachable");
    const key = nextKey(context.botId, context.prefixFrom);
    db().prepare(`INSERT INTO tracked_tasks (bot_id, key, seq, title, body, owner, status, version, editor, origin_thread, created_at, updated_at, pending, prior_status)
      VALUES (?, ?, ?, ?, ?, ?, 'started', 1, ?, ?, ?, ?, 'created', 'queued')`)
      .run(context.botId, key, Number(key.split("-").at(-1)), task.title, task.body, task.owner, context.editor, context.threadId, at, at);
    revise(context.botId, key, 1, ["title", "body", "owner", "status"], context.editor, at);
    writeLinks(context.botId, key, task.links);
    writeMessages(context.botId, key, task.messages);
    return trackedTask(context.botId, key)!;
  })) };
}

interface ParsedUpdate { key: string; version: number; title?: string; owner?: string; status?: TrackedStatus; body?: string; bodyEdits?: Array<{ old: string; new: string }>; addLinks: TrackedLink[]; removeLinks: string[]; addMessages: MessageAddress[] }

function parseUpdate(entry: unknown, index: number, context: LedgerContext, errors: string[]): ParsedUpdate | undefined {
  const at = `updates[${index}]`;
  if (!record(entry)) return void errors.push(`${at} must be an object`);
  if (typeof entry.key !== "string" || !entry.key) errors.push(`${at}.key is required`);
  if (!Number.isSafeInteger(entry.version)) errors.push(`${at}.version must be the integer version you last read`);
  const status = entry.status === undefined ? undefined : WRITABLE_STATUSES[String(entry.status)];
  if (entry.status !== undefined && !status) errors.push(`${at}.status must be one of ${Object.keys(WRITABLE_STATUSES).join(", ")}`);
  if (entry.body !== undefined && entry.body_edits !== undefined) errors.push(`${at}: give body or body_edits, not both`);
  const bodyEdits = entry.body_edits === undefined ? undefined : Array.isArray(entry.body_edits) ? entry.body_edits.flatMap((edit, editIndex) => {
    if (record(edit) && typeof edit.old_string === "string" && edit.old_string && typeof edit.new_string === "string") return [{ old: edit.old_string, new: edit.new_string }];
    return failed(errors, `${at}.body_edits[${editIndex}] needs old_string (non-empty) and new_string`, []);
  }) : void errors.push(`${at}.body_edits must be a list`);
  const removeLinks = entry.remove_links === undefined ? [] : Array.isArray(entry.remove_links) && entry.remove_links.every((url) => typeof url === "string") ? entry.remove_links as string[] : failed(errors, `${at}.remove_links must be a list of addresses`, []);
  const body = entry.body === undefined ? undefined : typeof entry.body === "string" && entry.body.length <= MAX_BODY ? entry.body : void errors.push(`${at}.body must be a string of at most ${MAX_BODY} characters`);
  return {
    key: String(entry.key), version: Number(entry.version), title: text(entry.title, `${at}.title`, errors, MAX_TITLE), owner: owner(entry.owner, `${at}.owner`, context, errors), status, body, bodyEdits,
    addLinks: links(entry.add_links, `${at}.add_links`, errors) ?? [], removeLinks, addMessages: addresses(entry.add_messages, `${at}.add_messages`, context, errors) ?? [],
  };
}

function editedBody(body: string, edits: ReadonlyArray<{ old: string; new: string }>, at: string, errors: string[]): string {
  return edits.reduce((current, edit, index) => {
    const count = current.split(edit.old).length - 1;
    if (count !== 1) return failed(errors, `${at}.body_edits[${index}]: old_string occurs ${count} times, it must occur exactly once`, current);
    return current.replace(edit.old, () => edit.new);
  }, body);
}

function changedByOthersSince(botId: string, update: ParsedUpdate, fields: readonly string[], editor: string): boolean {
  const since = db().prepare("SELECT fields, editor FROM tracked_task_revisions WHERE bot_id = ? AND key = ? AND version > ?").all(botId, update.key, update.version) as Array<{ fields: string; editor: string }>;
  return since.some((revision) => revision.editor !== editor && revision.fields.split(",").some((field) => fields.includes(field)));
}

export function updateTrackedTasks(context: LedgerContext, input: unknown): LedgerResult {
  if (!Array.isArray(input) || !input.length) return { ok: false, errors: ["updates must be a non-empty list"] };
  const errors: string[] = [];
  const updates = input.map((entry, index) => parseUpdate(entry, index, context, errors));
  if (errors.length) return { ok: false, errors };
  return transaction(() => {
    const conflicts: TrackedTask[] = [];
    const planned = updates.map((update, index) => {
      if (!update) throw new Error("unreachable");
      const row = rowOf(context.botId, update.key);
      if (!row) return void errors.push(`updates[${index}]: no task ${update.key}`);
      const body = update.bodyEdits ? editedBody(row.body, update.bodyEdits, `updates[${index}]`, errors) : update.body;
      const changes: Partial<Pick<Row, "title" | "owner" | "status" | "body">> = {
        ...(update.title !== undefined && update.title !== row.title ? { title: update.title } : {}),
        ...(update.owner !== undefined && update.owner !== row.owner ? { owner: update.owner } : {}),
        ...(update.status !== undefined && update.status !== row.status ? { status: update.status } : {}),
        ...(body !== undefined && body !== row.body ? { body } : {}),
      };
      const fields = Object.keys(changes);
      if (update.version > row.version) errors.push(`updates[${index}]: version ${update.version} is newer than ${update.key}'s ${row.version}`);
      else if (update.version < row.version && changedByOthersSince(context.botId, update, fields, context.editor)) conflicts.push(hydrate(context.botId, row));
      return { update, row, changes, fields };
    });
    if (errors.length || conflicts.length) return { ok: false as const, errors: conflicts.length ? [...errors, `changed since the version you read: ${conflicts.map((task) => `${task.key} (now version ${task.version}, by ${task.editor})`).join(", ")}; read them again and reconsider before retrying`] : errors, ...(conflicts.length ? { conflicts } : {}) };
    const at = Date.now();
    const tasks = planned.map((plan) => {
      if (!plan) throw new Error("unreachable");
      const { update, row, changes, fields } = plan;
      const touched = fields.length || update.addLinks.length || update.removeLinks.length || update.addMessages.length;
      if (!touched) return hydrate(context.botId, row);
      const version = row.version + 1;
      const reopensWork = update.addMessages.length > 0 && changes.status === undefined && isClosed(row.status) === false && row.status !== "started";
      db().prepare(`UPDATE tracked_tasks SET title = ?, owner = ?, status = ?, body = ?, version = ?, editor = ?, updated_at = ?,
        pending = ?, prior_status = ? WHERE bot_id = ? AND key = ?`).run(
        changes.title ?? row.title, changes.owner ?? row.owner, reopensWork ? "started" : changes.status ?? row.status, changes.body ?? row.body, version, context.editor, at,
        changes.status !== undefined ? null : reopensWork ? "created" : row.pending, changes.status !== undefined ? null : reopensWork ? row.status : row.prior_status,
        context.botId, update.key,
      );
      revise(context.botId, update.key, version, [...fields, ...(reopensWork ? ["status"] : []), ...(update.addLinks.length || update.removeLinks.length ? ["links"] : [])], context.editor, at);
      writeLinks(context.botId, update.key, update.addLinks, update.removeLinks);
      writeMessages(context.botId, update.key, update.addMessages);
      return trackedTask(context.botId, update.key)!;
    });
    return { ok: true as const, tasks };
  });
}

export function setTrackedState(botId: string, key: string, status: TrackedStatus, pending: Pending | null, worker?: { thread: string; attempt: boolean }, editor = "dusk"): TrackedTask | undefined {
  return transaction(() => {
    const row = rowOf(botId, key);
    if (!row) return undefined;
    const version = row.version + 1;
    const at = Date.now();
    db().prepare(`UPDATE tracked_tasks SET status = ?, pending = ?, prior_status = ?, version = ?, editor = ?, updated_at = ?,
      worker_thread = COALESCE(?, worker_thread), worker_attempt = worker_attempt + ? WHERE bot_id = ? AND key = ?`)
      .run(status, pending, pending === "created" ? row.status : null, version, editor, at, worker?.thread ?? null, worker?.attempt ? 1 : 0, botId, key);
    revise(botId, key, version, status === row.status ? [] : ["status"], editor, at);
    return trackedTask(botId, key);
  });
}

export function pendingFor(botId: string, threadId: string): Array<{ key: string; pending: Pending; prior: TrackedStatus | null; workerThread?: string }> {
  const rows = db().prepare("SELECT key, pending, prior_status, worker_thread FROM tracked_tasks WHERE bot_id = ? AND origin_thread = ? AND pending IS NOT NULL AND status = 'started'").all(botId, threadId) as Array<{ key: string; pending: Pending; prior_status: TrackedStatus | null; worker_thread: string | null }>;
  return rows.map((row) => ({ key: row.key, pending: row.pending, prior: row.prior_status, ...(row.worker_thread ? { workerThread: row.worker_thread } : {}) }));
}

export function archiveTrackedTask(botId: string, key: string, archived: boolean): TrackedTask | undefined {
  db().prepare("UPDATE tracked_tasks SET archived_at = ? WHERE bot_id = ? AND key = ?").run(archived ? Date.now() : null, botId, key);
  return trackedTask(botId, key);
}

export function deleteBotTrackedTasks(botId: string): void {
  transaction(() => {
    for (const table of ["tracked_tasks", "tracked_task_revisions", "tracked_task_links", "tracked_task_messages", "tracked_task_counters"]) db().prepare(`DELETE FROM ${table} WHERE bot_id = ?`).run(botId);
  });
}

export interface ListFilter { keys?: string[]; categories?: StatusCategory[]; owner?: string; cursor?: number; includeBody?: boolean }

export function parseListFilter(args: Record<string, unknown>, context: LedgerContext): ListFilter | { error: string } {
  const keys = args.keys === undefined ? undefined : Array.isArray(args.keys) && args.keys.every((key) => typeof key === "string") ? args.keys as string[] : null;
  if (keys === null) return { error: "keys must be a list of task keys" };
  const categories = args.status_categories === undefined ? undefined : Array.isArray(args.status_categories) && args.status_categories.every((category) => typeof category === "string" && category in CATEGORY_STATUS) ? args.status_categories as StatusCategory[] : null;
  if (categories === null) return { error: `status_categories must list some of ${Object.keys(CATEGORY_STATUS).join(", ")}` };
  const errors: string[] = [];
  const ownerId = owner(args.owner, "owner", context, errors);
  if (errors.length) return { error: errors[0]! };
  if (args.include_body === true && (!keys?.length || keys.length > MAX_BODIES)) return { error: `include_body needs keys, at most ${MAX_BODIES} of them` };
  const cursor = args.cursor === undefined ? undefined : Number(args.cursor);
  if (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < 0)) return { error: "cursor must come from an earlier list_tracked_tasks" };
  return { ...(keys ? { keys } : {}), ...(categories ? { categories } : {}), ...(ownerId !== undefined ? { owner: ownerId } : {}), ...(cursor !== undefined ? { cursor } : {}), ...(args.include_body === true ? { includeBody: true } : {}) };
}

export function listTrackedTasks(botId: string, filter: ListFilter): { open: TrackedTask[]; closed: TrackedTask[]; cursor?: number } {
  const statuses = filter.categories?.map((category) => CATEGORY_STATUS[category]);
  const all = botTasks(botId).filter((task) => (!filter.keys || filter.keys.includes(task.key)) && (!statuses || statuses.includes(task.status)) && (filter.owner === undefined || task.owner === filter.owner));
  const open = filter.cursor ? [] : all.filter((task) => !isClosed(task.status));
  const closedAll = all.filter((task) => isClosed(task.status));
  const start = filter.cursor ?? 0;
  const closed = closedAll.slice(start, start + CLOSED_PAGE);
  return { open, closed, ...(start + CLOSED_PAGE < closedAll.length ? { cursor: start + CLOSED_PAGE } : {}) };
}
