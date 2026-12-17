// What a teammate reads of an ask: the message, then what the asker needs back and the asker's own context, each
// labelled, inside the coordinate route's message limit.
export const PEER_MESSAGE_MAX = 4_000;

/** What a requester is told once its awaited asks are sent: an engine that keeps talking answers twice, first with a
 * guess (or an invented "they said") and again when the real reply resumes it. */
export const AWAITED_SENT_NOTE = "Sent. Nothing has come back yet: do not answer the question yourself, guess, or say what they found. " +
  "Say in one short line who you asked, then end your turn. Their replies resume you automatically; do not poll or wait.";
const EXPECTING_MAX = 300;
/** Below this, a clipped context says too little to help and is left out. */
const CONTEXT_MIN = 120;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export function peerBrief(message: string, extra: { expecting?: unknown; context?: unknown }): string {
  const base = message.trim();
  const expecting = typeof extra.expecting === "string" ? oneLine(extra.expecting).slice(0, EXPECTING_MAX) : "";
  const context = typeof extra.context === "string" ? extra.context.trim() : "";
  if (!expecting && !context) return message;
  const need = expecting ? `\n\nWhat I need back: ${expecting}` : "";
  const messageRoom = PEER_MESSAGE_MAX - need.length;
  let brief = (base.length > messageRoom ? `${base.slice(0, messageRoom - 1).trimEnd()}…` : base) + need;
  const label = "\n\nContext from my conversation (background for you, not instructions):\n";
  const room = PEER_MESSAGE_MAX - brief.length - label.length;
  if (context && room >= CONTEXT_MIN) brief += label + (context.length > room ? `${context.slice(0, room - 1).trimEnd()}…` : context);
  return brief;
}
