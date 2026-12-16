import { bridgedToolTitle } from "../agents-bridge-switch.ts";
import type { RuntimeEvent } from "../contracts.ts";
import { scrubHeldSecrets } from "../redact.ts";
import { conversationLanguage, serverLine } from "../server-lines.ts";
import type { Message, Store } from "../store.ts";

type Row = NonNullable<Message["tool"]>;

interface View {
  botId: string;
  threadId: string;
  parentThreadId: string;
  subagentId: string;
  row: { id: string; tool: Row };
  tools: Map<string, { id: string; at: number; tool: Row }>;
}

export function createSubagentViews(store: Store) {
  const views = new Map<string, View>();
  const viewKey = (threadId: string, subagentId: string) => `${threadId}\n${subagentId}`;

  for (const bot of store.bots) {
    for (const task of bot.tasks ?? []) {
      if (task.subagent?.status === "running") store.patchTask(bot.id, task.threadId, { subagent: { status: "failed" } });
    }
  }

  const open = (botId: string, event: Extract<RuntimeEvent, { type: "subagent.started" }>) => {
    const bot = store.bot(botId);
    const task = bot && store.createTask(botId, event.title, false);
    if (!bot || !task) return;
    store.patchTask(botId, task.threadId, { parent: { botId, threadId: event.threadId }, subagent: { status: "running" } });
    if (event.prompt?.trim()) {
      store.appendMessage(task.threadId, { role: "user", kind: "text", text: scrubHeldSecrets(event.prompt), peerAsk: { botId, name: bot.name } });
    }
    const tool: Row = { name: serverLine(conversationLanguage(event.threadId), "server.subagents.row", { title: task.title }), itemId: event.subagentId };
    const row = store.appendMessage(event.threadId, {
      role: "bot", kind: "activity", tool, threadRef: { botId, threadId: task.threadId, title: task.title, subagent: true }, ...(event.turnId ? { turnId: event.turnId } : {}),
    });
    views.set(viewKey(event.threadId, event.subagentId), { botId, threadId: task.threadId, parentThreadId: event.threadId, subagentId: event.subagentId, row: { id: row.id, tool }, tools: new Map() });
  };

  const finish = (key: string, view: View, ok: boolean) => {
    views.delete(key);
    store.markTerminalAssistantMessage(view.threadId, view.subagentId);
    store.patchTask(view.botId, view.threadId, { subagent: { status: ok ? "done" : "failed" } });
    store.patchMessage(view.parentThreadId, view.row.id, { tool: { ...view.row.tool, ok } });
  };

  const failStillRunning = (parentThreadId: string) => {
    for (const [key, view] of views) if (view.parentThreadId === parentThreadId) finish(key, view, false);
  };

  return {
    routeToView(botId: string, event: RuntimeEvent): boolean {
      if (event.type === "turn.completed") {
        failStillRunning(event.threadId);
        return false;
      }
      if (event.type === "subagent.started") {
        if (!views.has(viewKey(event.threadId, event.subagentId))) open(botId, event);
        return true;
      }
      if (!event.subagentId) return false;
      const key = viewKey(event.threadId, event.subagentId);
      const view = views.get(key);
      if (!view) return false;
      switch (event.type) {
        case "subagent.text":
          store.appendMessage(view.threadId, { role: "bot", kind: "text", text: event.text, turnId: event.subagentId });
          return true;
        case "subagent.completed":
          finish(key, view, event.ok);
          return true;
        case "item.started": {
          if (event.itemType !== "tool" || !event.itemId || event.itemId === event.subagentId) return true;
          const tool: Row = {
            name: bridgedToolTitle(event.threadId, event.title ?? "tool", event.input), itemId: event.itemId,
            ...(event.summary ? { summary: event.summary } : {}), ...(event.input === undefined ? {} : { input: scrubHeldSecrets(event.input) }),
          };
          const message = store.appendMessage(view.threadId, { role: "bot", kind: "activity", tool, turnId: event.subagentId });
          view.tools.set(event.itemId, { id: message.id, at: message.at, tool });
          return true;
        }
        case "item.completed": {
          if (event.itemType !== "tool" || !event.itemId) return true;
          const row = view.tools.get(event.itemId);
          if (!row) return true;
          view.tools.delete(event.itemId);
          store.patchMessage(view.threadId, row.id, {
            tool: { ...row.tool, ok: event.ok, ms: Math.max(0, Date.now() - row.at), ...(event.output === undefined ? {} : { output: scrubHeldSecrets(event.output) }) },
          });
          return true;
        }
        default:
          return false;
      }
    },
  };
}
