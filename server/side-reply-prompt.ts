import { DEFAULT_VOICE } from "./character.ts";
import { ranFor } from "./host/silence-restart.ts";
import { redactSecretsInText } from "./redact.ts";

export interface SideLine {
  who: "person" | "bot";
  text: string;
}

export interface SideRunning {
  label: string;
  ms: number;
}

export interface SideTaskState {
  /** The request the running task works on. */
  ask: string;
  ranMs: number;
  silentMs: number;
  /** The status line's words for what it does right now. */
  status?: string;
  running: readonly SideRunning[];
  alongside: readonly SideRunning[];
  /** What it has done so far, in plain words, newest last. */
  steps: readonly string[];
  checklist?: { title?: string; done: number; total: number; next?: string };
  /** What the bot has told the person during this task. */
  said: readonly string[];
}

export interface SidePromptInput {
  name: string;
  soul?: string;
  task: SideTaskState;
  /** The conversation before the new message, oldest first. */
  recent: readonly SideLine[];
  message: string;
  notesNow: boolean;
  /** The call can read and search the working folder. */
  readsFolder: boolean;
}

const SOUL_CHARS = 800;
const ASK_CHARS = 800;
const LINE_CHARS = 300;
const MESSAGE_CHARS = 1_500;
const STEPS = 8;
const RECENT = 8;
const REPLY_CHARS = 900;
const SILENT_MS = 3 * 60_000;

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

const runningLines = (prefix: string, items: readonly SideRunning[]) => items.map((item) => `- ${prefix}: ${clip(item.label, 100)}, for ${ranFor(item.ms)}`);

export function sideReplyPrompt(input: SidePromptInput): string {
  const { name, task } = input;
  const soul = clip(input.soul ?? "", SOUL_CHARS);
  const steps = task.steps.slice(-STEPS).map((step) => `- ${clip(step, 120)}`).join("\n") || "- (nothing yet)";
  const said = task.said.slice(-3).map((line) => `- ${clip(line, LINE_CHARS)}`).join("\n");
  const list = task.checklist;
  const recent = input.recent.slice(-RECENT).map((line) => `${line.who === "person" ? "Person" : name}: ${clip(line.text, LINE_CHARS)}`).join("\n");
  return [
    `You are ${name}, texting the person in a chat. You are partway through a task for them, and that work carries on without you: their new message reaches it ${input.notesNow ? "at its next step" : "once the task in progress is done"}. Write only a quick reply to the message; don't do, continue or plan the work here.`,
    soul ? `About you, in your own setup: ${soul}` : `Your voice: ${DEFAULT_VOICE}.`,
    "",
    "The task you are working on (what the person asked):",
    "<<<",
    clip(task.ask, ASK_CHARS) || "(not known)",
    ">>>",
    `Where the work stands, ${ranFor(task.ranMs)} in:`,
    ...(task.status ? [`- Doing now: ${clip(task.status, 80)}`] : []),
    ...runningLines("Running", task.running),
    ...runningLines("Also running alongside", task.alongside),
    `- Last heard from the work: ${task.silentMs < 60_000 ? "just now" : `${ranFor(task.silentMs)} ago`}`,
    "Done so far, newest last:",
    steps,
    ...(list ? [`Checklist${list.title ? ` "${clip(list.title, 80)}"` : ""}: ${list.done} of ${list.total} done${list.next ? `, next: ${clip(list.next, 100)}` : ""}.`] : []),
    ...(said ? ["What you told the person during this task:", said] : []),
    "",
    "The conversation before the new message, oldest first:",
    recent || "(none)",
    "",
    "The person's new message:",
    "<<<",
    clip(input.message, MESSAGE_CHARS),
    ">>>",
    "",
    "How to reply:",
    "- A question about the task, its progress or you: answer it directly from where the work stands.",
    input.readsFolder
      ? "- A question about the files of the work (\"does this change the nav?\"): you may read and search the working folder for it, a quick look of a few steps, and answer from what you find; never change anything. Anything else that needs looking up: say you'll check."
      : "- Anything that needs looking up: say you'll check.",
    `- A detail, correction or new request: acknowledge it and say it'll be handled in the work, and when, from where the work stands ("Sure, right after the tests."${input.notesNow ? "" : " or \"Got it, once this is done.\""}). Never decide what changes or say it is done.`,
    `- Write as ${name}, in the first person, in the language of the new message. To the person you are the one doing the work: never mention another process, a helper, a model, tools or the app.`,
    "- Text like a sharp friend: plain words and contractions, the answer first. Usually one short sentence, at most 40 words. No greeting, emoji, filler or recap, and never repeat their words back.",
    "- Answer only what they said. Say how the work is going only when they ask, and then in plain words (\"Going well, still running the tests.\").",
    `- When the work has not been heard from for ${ranFor(SILENT_MS)} or more, never say it is fine, going well or not stuck: say plainly how long it has been silent.`,
    `- Never state results, numbers, prices or facts that are not given above${input.readsFolder ? " or in the files you read" : ""}, and never promise a time.`,
    "",
    "Write the reply only.",
  ].join("\n");
}

export function sideReplyText(raw: string): string | null {
  const reply = redactSecretsInText(raw.replace(/\r/g, "").trim());
  return reply && reply.length <= REPLY_CHARS && !reply.includes("```") ? reply : null;
}

const alreadySaid = (reply: string) => `you already replied in the chat: ${JSON.stringify(reply)}. They have read it, so never acknowledge, repeat or answer it again`;

export function steerNote(reply: string): string {
  return `[dusk bot: the person sent this while you work, and ${alreadySaid(reply)}. If it changes or adds to the work, take it into your plan; if not, carry on. When you next write, say only what is new.]`;
}

export function continuationNote(reply: string): string {
  return `[dusk bot: the person sent this while your last turn was running, and ${alreadySaid(reply)}. If it changes or adds to the task, do that now: carry on with what is left of it, and if that part is already done, adjust the result to fit. If it needs nothing more, send nothing.]`;
}

export function unsortedNote(): string {
  return "[dusk bot: the person sent this while you work on their earlier ask, and it has had no reply yet. If it adds to or corrects that work, take it in; if it is a separate ask, do it as well and open each result with which ask it finishes. Keep the earlier task going unless they say to stop or drop it.]";
}

/** The note with a message sent right after the one that started the turn, before the bot said anything. */
export function burstNote(earlier: string): string {
  const before = earlier ? `their message before it, ${JSON.stringify(earlier.slice(0, 1_500))}` : "their message before it";
  return `[dusk bot: the person sent this right after ${before}, before you replied. Read both as one message and answer them together, once.]`;
}
