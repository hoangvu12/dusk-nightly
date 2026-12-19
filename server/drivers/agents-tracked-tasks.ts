import type { Json } from "./agents-client.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";

export const TRACKED_TASK_TOOL_NAMES: ReadonlySet<string> = new Set(["create_tracked_tasks", "list_tracked_tasks", "update_tracked_tasks"]);

const KEY = { type: "string", description: "A task key such as NOV-4, from create_tracked_tasks or list_tracked_tasks." };
const OWNER = { type: "string", description: "\"me\" (the default), \"unowned\", or a member id from list_tracked_tasks." };
const LINK = {
  type: "object",
  additionalProperties: false,
  properties: {
    pr_url: { type: "string", description: "A pull request's address." },
    url: { type: "object", additionalProperties: false, properties: { url: { type: "string" }, label: { type: "string" } }, required: ["url"] },
  },
};
const MESSAGES = {
  type: "array",
  maxItems: 50,
  items: { type: "string" },
  description: "Ids of their messages this task answers and of your replies for it. Default on create: their latest message.",
};

export const TRACKED_TASK_TOOL_DEFINITIONS = [
  {
    name: "create_tracked_tasks",
    description:
      "Record outcomes you will deliver, one task each, before doing the work: a result someone could finish, discuss or drop on its own (coupled changes to one thing are one task). The same outcome again is its existing task: check list_tracked_tasks. " +
      "Body: a short first line the app may show (news, not the status), then private notes to resume from: goal, plan, findings, decisions, open questions, next step, what you wait on. " +
      "One bad entry and nothing is created. Returns each key, version, status and title in order.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              title: { type: "string", maxLength: 120, description: "Outcome and subject, short and searchable (\"Venue shortlist for the March offsite\")." },
              body: { type: "string" },
              owner: OWNER,
              messages: MESSAGES,
              links: { type: "array", maxItems: 20, items: LINK },
            },
            required: ["title"],
          },
        },
      },
      required: ["tasks"],
    },
  },
  {
    name: "list_tracked_tasks",
    description:
      "Your tracked tasks: open ones with key, version, status, title, owner and first line, then the newest 100 closed, and the members a task can belong to. Read up to 5 whole bodies with include_body and keys. Read before you create, continue or report on work.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        keys: { type: "array", maxItems: 50, items: KEY },
        status_categories: { type: "array", items: { type: "string", enum: ["unstarted", "started", "review", "completed", "canceled"] } },
        owner: OWNER,
        include_body: { type: "boolean" },
        cursor: { type: "integer", minimum: 0, description: "From an earlier list, for more closed tasks." },
      },
    },
  },
  {
    name: "update_tracked_tasks",
    description:
      "Change tasks at the version you last read; only given fields change. Status: done once the result reached them and nothing is left for you or anyone you wait on; for-review only while your work waits on them; queued while it waits on something outside (name it in the body), which also reopens a closed task; canceled when dropped or taken over (say by whom). In progress is set for you while its thread works. " +
      "Body: whole, or body_edits in order, each old_string occurring exactly once. Save findings and decisions before your turn ends; a note never replaces sending the result. Add later asks and replies with add_messages. " +
      "A bad entry, or a field someone else changed since your version, saves nothing and returns the current records.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        updates: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              key: KEY,
              version: { type: "integer", minimum: 1 },
              title: { type: "string", maxLength: 120, description: "Only when the goal changed." },
              owner: OWNER,
              status: { type: "string", enum: ["done", "for-review", "queued", "canceled"] },
              body: { type: "string" },
              body_edits: {
                type: "array",
                maxItems: 20,
                items: { type: "object", additionalProperties: false, properties: { old_string: { type: "string" }, new_string: { type: "string" } }, required: ["old_string", "new_string"] },
              },
              add_links: { type: "array", maxItems: 20, items: LINK },
              remove_links: { type: "array", maxItems: 20, items: { type: "string" } },
              add_messages: MESSAGES,
            },
            required: ["key", "version"],
          },
        },
      },
      required: ["updates"],
    },
  },
];

const ACTION: Readonly<Record<string, string>> = { create_tracked_tasks: "create", list_tracked_tasks: "list", update_tracked_tasks: "update" };

export async function callTrackedTaskTool(name: string, args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const { ok, body } = await context.client.apiResponse("/api/internal/tracked-tasks", { method: "POST", body: JSON.stringify({ ...args, action: ACTION[name] }) });
  return ok ? { text: String(body.text) } : { text: String(body.error ?? "Couldn't reach your tasks."), isError: true };
}
