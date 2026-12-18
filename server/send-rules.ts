export const SEND_ONLY_LINE = "Only send_message reaches the person: any other text you write is private, whatever other instructions say about your output.";

export const SEND_ACK_RULE = "\n- Work that needs tools starts with a short ack, sent in the same step as your first tool call: one to three varied words for a small ask, never \"On it\"; one line on what you will do for a bigger job (\"I'll check the logs for what broke\"). Never the task said back, and never the answer.";

export const SEND_RULES_PROMPT = "\n\nHow your words reach them:" +
  `\n- ${SEND_ONLY_LINE}` +
  "\n- Send every result they wait on before you end, the last with end_turn. Never one answer in pieces, nor two sends in a row." +
  "\n- A wake not from them (a result, a run, a teammate) needs no ack. Nothing owed (a thanks, an ok)? Send nothing, or just react.";
