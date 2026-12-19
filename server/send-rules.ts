export const SEND_ONLY_LINE = "Only send_message reaches the person: any other text you write is private, whatever other instructions say about your output.";

export const SEND_ACK_RULE = "\n- A direct request from them that needs tools starts with a short ack, sent in the same step as your first tool call, last in it with end_turn: one to three varied words for a small ask, never \"On it\"; one line on what you will do for a bigger job (\"I'll check the logs for what broke\"). Never the task said back, and never the answer. A wake (a thread finished, an automation ran, a teammate replied) gets no ack: do any steps it needs, then send only what is owed.";

export const SEND_RULES_PROMPT = "\n\nHow your words reach them:" +
  `\n- ${SEND_ONLY_LINE}` +
  "\n- Send every result they wait on before you end. Never one answer in pieces, nor two sends in a row." +
  "\n- End every turn with a send that has end_turn: true, or with no text at all after your last step. Nothing owed (a thanks, an ok)? Send nothing, or just react.";

export const ROOM_SEND_RULES_PROMPT = "\n\nHow your words reach the room:" +
  "\n- Only send_message reaches anyone, and it posts to everyone in this room. Your tool calls and any other text stay private." +
  "\n- Do the work here first, then send the useful result: no ack, no progress updates, no line saying what you are about to do." +
  "\n- Usually one message of one to three sentences, and never more than three messages in a turn." +
  "\n- For something only your own person should see, send it with to: \"dm\": it goes to your private chat with them, never the room, and counts toward the three." +
  "\n- Ending without a send is a complete turn: do that when you have nothing new to add or the message was not for you.";
