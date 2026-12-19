import type { Store } from "../store.ts";
import { writeGreeting, type GreetingFacts } from "../new-chat-greeting.ts";

type ChatStore = Pick<Store, "bot" | "taskByThread" | "groupByThread" | "activePath">;

export function createNewChat(deps: {
  /** A getter: the server builds this before its store exists. */
  store(): ChatStore;
  /** The bot's own notes about the person this chat is for. */
  notes(botId: string, threadId: string): string;
  language(threadId: string): string | undefined;
  /** False where the bot's other conversations may be other people's (a Team Cloud): the greeting reads none of them. */
  /** The bot's one-shot writer, booked to the usage ledger; null when it has none. */
  writer(botId: string): ((prompt: string, options: { signal: AbortSignal; timeoutMs: number }) => Promise<string>) | null;
  /** The plain line written when no greeting comes back in time. */
  fallback(threadId: string): string;
  /** Writes it as the bot's own message. */
  post(threadId: string, text: string): void;
  log?(line: string): void;
}) {
  const greeting = new Set<string>();
  function facts(botId: string, threadId: string): GreetingFacts | null {
    const bot = deps.store().bot(botId);
    if (!bot) return null;
    return { botName: bot.name, ...(deps.language(threadId) ? { language: deps.language(threadId) } : {}), notes: deps.notes(botId, threadId) };
  }
  function greetNewChat(botId: string, threadId: string): void {
    const store = deps.store();
    if (greeting.has(threadId) || !store.taskByThread(botId, threadId) || store.groupByThread(threadId) || store.activePath(threadId).length) return;
    greeting.add(threadId);
    void writeGreeting({
      facts: facts(botId, threadId),
      generate: deps.writer(botId),
      fallback: deps.fallback(threadId),
      stillEmpty: () => Boolean(deps.store().taskByThread(botId, threadId)) && deps.store().activePath(threadId).length === 0,
      post: (text) => deps.post(threadId, text),
      ...(deps.log ? { log: deps.log } : {}),
    }).catch(() => undefined).finally(() => greeting.delete(threadId));
  }
  function leftForNewChat(botId: string, fromThreadId: string, newThreadId: string): void {
    const store = deps.store();
    if (fromThreadId === newThreadId || !store.taskByThread(botId, fromThreadId) || store.groupByThread(fromThreadId)) return;
    if (newThreadId) greetNewChat(botId, newThreadId);
  }
  return { leftForNewChat, greetNewChat };
}
