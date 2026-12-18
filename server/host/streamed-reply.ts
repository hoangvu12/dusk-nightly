import type { RuntimeEvent } from "../contracts.ts";
import type { Store } from "../store.ts";

export interface StreamedReplyDeps {
  store: Pick<Store, "messagesFor" | "patchMessage">;
  speaksBySend(event: Pick<RuntimeEvent, "threadId" | "providerInstanceId">): boolean;
}

export function runsNotice(nodes: ReadonlyArray<{ threadId: string; status: string; mode: string }>, threadId: string): boolean {
  return nodes.some((node) => node.threadId === threadId && node.status === "running" && node.mode === "notify");
}

export function createStreamedReply(deps: StreamedReplyDeps) {
  const { store } = deps;
  // A person's Stop keeps the words already streamed and nothing after: each thread's reply text since its last finished
  // item, and that text frozen at the first frame after the Stop (landed as the turn's last bubble, then cleared).
  const streamedReply = new Map<string, string>(), replyAtStop = new Map<string, string>();
  /** The streaming reply's words the person's app showed when they pressed Stop: what is kept ends there. */
  const replySaidAtStop = new Map<string, string>();
  const flatWords = (text: string) => text.replace(/\s+/g, " ").trim();
  const keptAtStop = (threadId: string, turnId: string | undefined, streamed: string) => {
    const said = replySaidAtStop.get(threadId);
    if (said === undefined) return streamed;
    // the item they watched is still streaming: keep exactly what they saw
    if (flatWords(streamed).startsWith(flatWords(said))) return said;
    // it finished on its way to the Stop: its bubble ends where they stopped seeing it, and nothing after is kept
    const bubble = store.messagesFor(threadId).findLast((message) => message.role === "bot" && message.kind === "text" && message.turnId === turnId);
    const landed = flatWords(bubble?.text ?? "");
    if (bubble && landed !== flatWords(said) && landed.startsWith(flatWords(said))) store.patchMessage(threadId, bubble.id, { text: said });
    return "";
  };
  const freezeAtStop = (threadId: string, turnId: string | undefined) => {
    if (replyAtStop.has(threadId)) return;
    replyAtStop.set(threadId, keptAtStop(threadId, turnId, streamedReply.get(threadId) ?? ""));
  };
  const isPrivate = (event: RuntimeEvent) => (event.type === "content.delta" && event.streamKind === "assistant_text" ? !event.synthetic
    : event.type === "item.completed" && event.itemType === "assistant_text" && !event.sent && !event.synthetic) && deps.speaksBySend(event);

  return {
    speaksBySend: deps.speaksBySend,
    isPrivate,
    saidAtStop(threadId: string, said: string): void {
      replySaidAtStop.set(threadId, said);
    },
    turnStarted(threadId: string): void {
      streamedReply.delete(threadId);
      replyAtStop.delete(threadId);
      replySaidAtStop.delete(threadId);
    },
    shown(event: RuntimeEvent, afterPersonStop: boolean): RuntimeEvent | null {
      const { threadId } = event;
      if (isPrivate(event)) return null;
      if (event.type === "content.delta" && event.streamKind === "assistant_text") {
        if (afterPersonStop) { freezeAtStop(threadId, event.turnId); return null; }
        streamedReply.set(threadId, (streamedReply.get(threadId) ?? "") + event.delta);
        return event;
      }
      if (event.type === "item.completed" && event.itemType === "assistant_text") {
        if (afterPersonStop) { freezeAtStop(threadId, event.turnId); return null; }
        streamedReply.delete(threadId);
      }
      return event;
    },
    /** The half answer that streamed before the Stop, handed over once. */
    takeKept(threadId: string): string {
      const kept = replyAtStop.get(threadId) ?? "";
      replyAtStop.set(threadId, "");
      return kept;
    },
    keptAtTurnEnd(threadId: string, turnId: string | undefined): string {
      return replyAtStop.get(threadId) ?? keptAtStop(threadId, turnId, streamedReply.get(threadId) ?? "");
    },
    replyEnded(threadId: string): void {
      streamedReply.delete(threadId);
      replyAtStop.delete(threadId);
      replySaidAtStop.delete(threadId);
    },
  };
}
