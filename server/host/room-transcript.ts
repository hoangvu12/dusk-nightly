import type { TurnDigest } from "../../shared/digest.ts";
import { digestPromptLine } from "../digest.ts";
import { escapeNotes, peerProvenanceNote, webhookPostNote } from "../peer-provenance.ts";
import { lineNote } from "../provenance-label.ts";
import { peerName } from "../peer-roster.ts";
import { roomReactionNote } from "../reactions.ts";
import { speakerOf, transcriptText, type PersonName } from "../replies.ts";
import { roomTurnNarrationIds } from "../room-reply.ts";
import type { Message, Store } from "../store.ts";

export interface RoomLine {
  id: string;
  text: string;
}

export interface RoomWindow {
  text: string;
  lines: RoomLine[];
  order: string[];
  readable: string[];
}

export function isRoomContextMessage(m: Pick<Message, "kind" | "text" | "digest" | "roomRequest">): boolean {
  return Boolean((m.kind === "text" && m.text) || (m.kind === "digest" && m.digest && !passedTurn(m.digest)) || m.roomRequest?.phase === "result");
}

function passedTurn(digest: TurnDigest): boolean {
  return !digest.tools.length && !digest.toolsDropped && !digest.memory.length && !digest.reply.trim() &&
    !digest.files?.changed.length && !digest.files?.added.length && !digest.files?.deleted.length;
}

export interface RoomTranscriptDeps {
  store: Pick<Store, "messagesFor">;
  teammateReportContext(requestId: string, readerBotId?: string): string;
}

export function createRoomTranscript({ store, teammateReportContext }: RoomTranscriptDeps) {
  function window(
    threadId: string,
    userName: PersonName,
    textOverrides?: ReadonlyArray<{ messageId: string; text: string }>,
    readerBotId?: string,
  ): RoomWindow {
    const messages = store.messagesFor(threadId);
    const messagesById = new Map(messages.map((message) => [message.id, message]));
    const overrides = new Map(textOverrides?.map((override) => [override.messageId, override.text]));
    const narration = roomTurnNarrationIds(messages);
    const context = messages.filter(isRoomContextMessage);
    const readable = context.filter((m) => !narration.has(m.id));
    const render = (m: Message): string => {
      if (m.kind === "digest" && m.digest) {
        return digestPromptLine(m.digest, m.from ? peerName(m.from.name) : "a bot");
      }
      if (m.roomRequest?.phase === "result") {
        return teammateReportContext(m.roomRequest.id, readerBotId);
      }
      const overridden = overrides.get(m.id);
      const rendered = overridden !== undefined ? { ...m, text: overridden } : m;
      const person = speakerOf(userName, m);
      const speaker = m.role === "user" ? person : m.from ? peerName(m.from.name) : "Bot";
      const body = escapeNotes(transcriptText(rendered, messagesById, userName));
      // An outside app chose these words: the bot it is shown as reads the note too, and one JSON string cannot start a line of its own.
      if (m.webhookPost && m.role === "bot") return `${webhookPostNote(m.from?.name ?? "Bot")}\n${speaker}: ${JSON.stringify(body)}`;
      const note = lineNote(m, { shared: false, name: () => person });
      if (note) return `${note}\n${speaker}: ${JSON.stringify(body)}${roomReactionNote(m, userName)}`;
      const line = `${speaker}: ${body}${roomReactionNote(m, userName)}`;
      if (!m.peerPost || !m.from || m.from.botId === readerBotId) return line;
      return `${peerProvenanceNote({ botName: m.from.name, delivery: "post_to_room", unattended: m.peerPost.unattended })}\n${line}`;
    };
    const texts = readable.map(render);
    return {
      text: texts.join("\n"),
      lines: readable.map((m, index) => ({ id: m.id, text: texts[index]! })),
      order: context.map((m) => m.id),
      readable: readable.map((m) => m.id),
    };
  }

  return { window };
}
