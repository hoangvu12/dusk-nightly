// `/clear`, `/new` and `/reset`: typed in the app's composer, on the phone, in Telegram or Discord, or sent through the
// API, they ask to reset the conversation instead of reaching the bot as words. Shared so every surface reads them alike.

export type ChatCommand = { kind: "clear" };

/** The whole message is one command. A chat app's `@handle` after the name is allowed. Anything else, a command inside a
 * sentence included, is ordinary text. */
export function parseChatCommand(text: string): ChatCommand | null {
  const match = /^\s*\/([a-z]+)(?:@[\w]+)?\s*$/i.exec(text);
  const name = match?.[1]!.toLowerCase();
  return name === "clear" || name === "new" || name === "reset" ? { kind: "clear" } : null;
}

/** Messages after the latest reset, the only ones the bot, its searches and the chat still show. */
export function sinceCleared<M extends { kind: string; compaction?: { cleared?: true } }>(messages: readonly M[]): M[] {
  const at = messages.findLastIndex((message) => message.kind === "compaction" && message.compaction?.cleared === true);
  return at < 0 ? [...messages] : messages.slice(at + 1);
}
