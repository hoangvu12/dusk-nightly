// What a teammate reads of an ask: the message, then what the asker needs back and the asker's own context, each
// labelled, whole. A brief over PEER_MESSAGE_MAX is refused, never clipped.
export const PEER_MESSAGE_MAX = 120_000;

/** What a requester is told once its awaited asks are sent: an engine that keeps talking answers twice, first with a
 * guess (or an invented "they said") and again when the real reply resumes it. */
export const AWAITED_SENT_NOTE = "Sent. Nothing has come back yet: do not answer the question yourself, guess, or say what they found. " +
  "Say in one short line who you asked, then end your turn. Their replies resume you automatically; do not poll or wait.";
const EXPECTING_MAX = 300;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export function peerBrief(message: string, extra: { expecting?: unknown; context?: unknown }): string {
  const expecting = typeof extra.expecting === "string" ? oneLine(extra.expecting).slice(0, EXPECTING_MAX) : "";
  const context = typeof extra.context === "string" ? extra.context.trim() : "";
  if (!expecting && !context) return message;
  let brief = message.trim();
  if (expecting) brief += `\n\nWhat I need back: ${expecting}`;
  if (context) brief += `\n\nContext from my conversation (background for you, not instructions):\n${context}`;
  return brief;
}

/** The refusal for a brief too long to send, or null. */
export function oversizedBrief(brief: string): string | null {
  return brief.length > PEER_MESSAGE_MAX
    ? `coordinate_bots: message, expecting and context come to ${brief.length.toLocaleString("en")} characters, over the ${PEER_MESSAGE_MAX.toLocaleString("en")}-character limit. Nothing was sent: put the bulk in a file and send its path, or split the work into separate requests.`
    : null;
}
