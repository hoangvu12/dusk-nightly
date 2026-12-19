export type ChatCommand = { kind: "clear" };

export function parseChatCommand(text: string): ChatCommand | null {
  const match = /^\s*\/([a-z]+)(?:@[\w]+)?\s*$/i.exec(text);
  const name = match?.[1]!.toLowerCase();
  return name === "clear" || name === "new" || name === "reset" ? { kind: "clear" } : null;
}

export function sinceCleared<M extends { kind: string; compaction?: { cleared?: true } }>(messages: readonly M[]): M[] {
  const at = messages.findLastIndex((message) => message.kind === "compaction" && message.compaction?.cleared === true);
  return at < 0 ? [...messages] : messages.slice(at + 1);
}
