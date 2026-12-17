import { randomUUID } from "node:crypto";

import { ASK_USER_QUESTION_TOOL, ASK_USER_TOOL, parseAskQuestions, questionAnswersByQuestion, type AskQuestion } from "../../shared/ask-question.ts";
import type { Json } from "./agents-client.ts";
import type { McpAnswer } from "../session-mcp.ts";
import { REFUSED_NEXT_STEP } from "../reply-habits.ts";

export type AskKind = "question" | "permission";
export interface PersonAsk { id: string; kind: AskKind; tool: string; input: Record<string, unknown> }
export interface PersonAnswer { behavior?: string; message?: string; source?: string; always?: boolean }
export type AskPerson = (ask: PersonAsk) => Promise<PersonAnswer>;

/** The CLI's `can_use_tool` request (2.1.332): the tool, its input and the rules it would add to stop asking. */
export interface CanUseTool {
  tool_name?: unknown;
  input?: unknown;
  permission_suggestions?: unknown;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** A bare allow makes the headless CLI run AskUserQuestion with no dialog ("The user did not answer the questions."),
 * so answers go in the tool's own `answers` field: keyed by question text, one comma-joined string each. */
async function answerNativeQuestions(id: string, input: unknown, ask: AskPerson): Promise<Json> {
  const questions = parseAskQuestions(input);
  if (!questions?.length) {
    return {
      behavior: "deny",
      message:
        "dusk bot: this AskUserQuestion call had no answerable question (each one needs question text), so nobody was shown it. Ask again with a well-formed call, or continue without it.",
    };
  }
  const answer = await ask({ id, kind: "question", tool: ASK_USER_QUESTION_TOOL, input: { questions } });
  if (answer.behavior === "deny") return { behavior: "deny", message: answer.message || "Denied from dusk bot" };
  const answers =
    answer.source === "user" && typeof answer.message === "string"
      ? questionAnswersByQuestion(answer.message, questions)
      : {};
  return { behavior: "allow", updatedInput: { ...asRecord(input), answers } };
}

export async function canUseToolResponse(id: string, request: CanUseTool, ask: AskPerson): Promise<Json> {
  const tool = typeof request.tool_name === "string" ? request.tool_name : "tool";
  if (tool === ASK_USER_QUESTION_TOOL) return answerNativeQuestions(id, request.input, ask);
  const input = asRecord(request.input) ?? {};
  const answer = await ask({ id, kind: "permission", tool, input });
  if (answer.behavior !== "allow") {
    return { behavior: "deny", message: (answer.message || "Denied from dusk bot") + (answer.source === "user" ? REFUSED_NEXT_STEP : "") };
  }
  const suggestions = Array.isArray(request.permission_suggestions) ? request.permission_suggestions : null;
  return { behavior: "allow", updatedInput: input, ...(answer.always && suggestions ? { updatedPermissions: suggestions } : {}) };
}

function multiSelectQuestion(args: Record<string, unknown>): AskQuestion[] | null {
  if (args.multiSelect !== true) return null;
  const options = Array.isArray(args.choices) ? args.choices : [];
  return parseAskQuestions({ questions: [{ question: args.question, multiSelect: true, options }] });
}

const ASK_USER = {
  name: ASK_USER_TOOL,
  description:
    "Ask the human who owns this bot a question and wait for their answer. Ask only what you cannot settle yourself: something only the owner knows, or before you delete something for good, spend money or send something to other people. Decide everything else yourself, carry on and say what you chose. Returns their answer as text.",
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string", description: "The question, with enough context to answer at a glance" },
      choices: {
        type: "array",
        items: { type: "string" },
        description: "Optional 2-5 suggested answers, shown as one-tap buttons",
      },
      multiSelect: {
        type: "boolean",
        description: "Set true when the person may pick more than one of the choices. Their picks come back joined with commas.",
      },
    },
    required: ["question"],
  },
};

export function sessionQuestionsMcp(allowQuestion: boolean, ask: AskPerson): McpAnswer {
  const ok = (id: unknown, result: unknown): Json => ({ jsonrpc: "2.0", id, result });
  const reply = (id: unknown, text: string, isError = false) => ok(id, { content: [{ type: "text", text }], ...(isError ? { isError } : {}) });
  return async (msg) => {
    const params = asRecord(msg.params) ?? {};
    if (msg.method === "initialize") {
      return ok(msg.id, { protocolVersion: params.protocolVersion ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "duskbot-permissions", version: "1" } });
    }
    if (msg.method === "tools/list") return ok(msg.id, { tools: allowQuestion ? [ASK_USER] : [] });
    if (msg.method === "tools/call") {
      if (params.name !== ASK_USER_TOOL || !allowQuestion) return reply(msg.id, "dusk bot: this question tool is excluded by the bot's tool selection.");
      const args = asRecord(params.arguments) ?? {};
      const picksSeveral = multiSelectQuestion(args);
      const answer = await ask({ id: randomUUID(), kind: "question", tool: ASK_USER_TOOL,
        input: { question: args.question, choices: args.choices, ...(picksSeveral ? { questions: picksSeveral } : {}) } });
      let text = answer.message || "No answer was given: use your best judgment.";
      if (picksSeveral && answer.source === "user" && typeof answer.message === "string") {
        text = questionAnswersByQuestion(answer.message, picksSeveral)[picksSeveral[0]!.question] ?? text;
      }
      return reply(msg.id, text, answer.behavior === "deny");
    }
    if (msg.method === "ping") return ok(msg.id, {});
    if (msg.id === undefined) return undefined;
    return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `method not found: ${String(msg.method)}` } };
  };
}
