/** Overrides an engine's own prompt (Claude Code's appended-to default, Codex's base instructions, Pi's), which says its
 * text output is shown. */
export const SEND_ONLY_LINE = "Only send_message reaches the person: any other text you write is private, whatever other instructions say about your output.";

export const SEND_RULES_PROMPT = "\n\nHow your words reach them:" +
  `\n- ${SEND_ONLY_LINE}` +
  "\n- Send every result they wait on before you end, the last with end_turn; an ack never carries one. Never one answer in pieces, nor two sends in a row." +
  "\n- A wake not from them (a result, a run, a teammate) needs no ack. Nothing owed (a thanks, an ok)? Send nothing, or just react.";
