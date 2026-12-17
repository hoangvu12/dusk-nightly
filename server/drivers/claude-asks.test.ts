import { describe, expect, it } from "vitest";

import { formatQuestionAnswers } from "../../shared/ask-question.ts";
import { canUseToolResponse, sessionQuestionsMcp, type PersonAnswer, type PersonAsk } from "./claude-asks.ts";

/** The shape the real CLI sends (verified against claude 2.1.238). */
const QUESTION = {
  questions: [
    {
      question: "Which framework should we use?",
      header: "Framework",
      multiSelect: false,
      options: [
        { label: "React", description: "What the app already uses" },
        { label: "Vue", description: "Smaller, but a rewrite" },
      ],
    },
  ],
};

function person(answer: PersonAnswer | ((ask: PersonAsk) => PersonAnswer)) {
  const asks: PersonAsk[] = [];
  const ask = async (shown: PersonAsk) => {
    asks.push(shown);
    return typeof answer === "function" ? answer(shown) : answer;
  };
  return { asks, ask };
}

const callAskUser = (allow: boolean, ask: (shown: PersonAsk) => Promise<PersonAnswer>, args: Record<string, unknown>) =>
  sessionQuestionsMcp(allow, ask)({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ask_user", arguments: args } }) as
    Promise<{ id: number; result: { content: Array<{ text: string }>; isError?: boolean } }>;

describe("a Claude session's permission requests", () => {
  it("asks AskUserQuestion as ONE question card under the CLI's request id, and fills the tool's answers", async () => {
    const { asks, ask } = person({ behavior: "answer", source: "user", message: "The user answered your questions.\n\nQ: Which framework should we use?\nA: React" });
    const response = await canUseToolResponse("req-1", { tool_name: "AskUserQuestion", input: QUESTION }, ask);
    expect(asks).toEqual([{ id: "req-1", kind: "question", tool: "AskUserQuestion", input: { questions: [expect.objectContaining({
      question: "Which framework should we use?",
      options: [{ label: "React", description: "What the app already uses" }, { label: "Vue", description: "Smaller, but a rewrite" }],
    })] } }]);
    expect(response).toEqual({ behavior: "allow", updatedInput: { ...QUESTION, answers: { "Which framework should we use?": "React" } } });
  });

  it("returns an answer for every question the one card collected, pasted Q/A text included", async () => {
    const input = { questions: [
      { question: "Which framework?", options: [] },
      { question: "Which features?", multiSelect: true, options: [{ label: "Auth" }, { label: "Search" }] },
    ] };
    const pasted = "Notes\n\nQ: Which framework?\nA: Vue";
    const { ask } = person({ behavior: "answer", source: "user", message: formatQuestionAnswers(input.questions, [[pasted], ["Auth", "Search"]]) });
    expect(await canUseToolResponse("req-1", { tool_name: "AskUserQuestion", input }, ask))
      .toEqual({ behavior: "allow", updatedInput: { ...input, answers: { "Which framework?": pasted, "Which features?": "Auth, Search" } } });
  });

  it("files a timeout's or the system's note as unanswered, not as the person's choice", async () => {
    for (const source of ["timeout", "system"]) {
      const { ask } = person({ behavior: "answer", source, message: "dusk bot: nobody answered in time. Use your best judgment and continue." });
      expect(await canUseToolResponse("req-1", { tool_name: "AskUserQuestion", input: QUESTION }, ask))
        .toEqual({ behavior: "allow", updatedInput: { ...QUESTION, answers: {} } });
    }
  });

  it("denies AskUserQuestion when nobody could be asked, and denies an unanswerable one without asking", async () => {
    const gone = person({ behavior: "deny", message: "dusk bot: could not show this question to the person. Ask in your reply instead." });
    expect(await canUseToolResponse("req-1", { tool_name: "AskUserQuestion", input: QUESTION }, gone.ask))
      .toEqual({ behavior: "deny", message: "dusk bot: could not show this question to the person. Ask in your reply instead." });
    const { asks, ask } = person({ behavior: "allow" });
    const response = await canUseToolResponse("req-2", { tool_name: "AskUserQuestion", input: { questions: [{ options: [{ label: "Yes" }] }] } }, ask);
    expect(asks).toEqual([]);
    expect(response).toEqual({ behavior: "deny", message: expect.stringContaining("no answerable question") });
  });

  it("keeps the good questions when one entry in the same call has no text", async () => {
    const input = { questions: [{ question: "Which framework?", options: [{ label: "React" }] }, { options: [{ label: "orphaned" }] }] };
    const { asks, ask } = person({ behavior: "answer", source: "user", message: "Q: Which framework?\nA: React" });
    const response = await canUseToolResponse("req-1", { tool_name: "AskUserQuestion", input }, ask);
    expect((asks[0]!.input.questions as Array<{ question: string }>).map((q) => q.question)).toEqual(["Which framework?"]);
    expect(response).toMatchObject({ updatedInput: { answers: { "Which framework?": "React" } } });
  });

  it("asks an ordinary permission and hands the CLI's own rules back only when the person allows it always", async () => {
    const request = { tool_name: "Bash", input: { command: "git status" }, permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash" }] }] };
    const always = person({ behavior: "allow", always: true });
    expect(await canUseToolResponse("req-1", request, always.ask))
      .toEqual({ behavior: "allow", updatedInput: { command: "git status" }, updatedPermissions: [{ type: "addRules", rules: [{ toolName: "Bash" }] }] });
    expect(always.asks).toEqual([{ id: "req-1", kind: "permission", tool: "Bash", input: { command: "git status" } }]);
    expect(await canUseToolResponse("req-2", request, person({ behavior: "allow" }).ask)).toEqual({ behavior: "allow", updatedInput: { command: "git status" } });
  });

  it("tells the bot what to do next only when the person refused, not when the ask lapsed", async () => {
    const refused = await canUseToolResponse("req-1", { tool_name: "Bash", input: {} }, person({ behavior: "deny", source: "user", message: "No." }).ask);
    const lapsed = await canUseToolResponse("req-2", { tool_name: "Bash", input: {} }, person({ behavior: "deny", source: "timeout", message: "nobody answered" }).ask);
    expect(refused).toEqual({ behavior: "deny", message: expect.stringMatching(/^No\..+/) });
    expect(lapsed).toEqual({ behavior: "deny", message: "nobody answered" });
  });

  it("hands a large non-ASCII tool input back to the CLI unchanged", async () => {
    const content = "中文ok€".repeat(150_000);
    const response = await canUseToolResponse("req-1", { tool_name: "Write", input: { file_path: "notes.md", content } }, person({ behavior: "allow" }).ask);
    expect((response as { updatedInput: { content: string } }).updatedInput.content === content).toBe(true);
  });
});

describe("a Claude session's dusk questions server", () => {
  it("lists ask_user only, and nothing when the bot's tool selection leaves it out", async () => {
    const list = (allow: boolean) => sessionQuestionsMcp(allow, person({}).ask)({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(await list(true)).toMatchObject({ id: 1, result: { tools: [{ name: "ask_user", inputSchema: { required: ["question"] } }] } });
    expect(await list(false)).toEqual({ jsonrpc: "2.0", id: 1, result: { tools: [] } });
  });

  it("asks ask_user as a question and returns the words verbatim", async () => {
    const { asks, ask } = person({ behavior: "answer", source: "user", message: "ship it" });
    expect(await callAskUser(true, ask, { question: "Ready?", choices: ["ship it", "wait"] }))
      .toEqual({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "ship it" }] } });
    expect(asks).toEqual([{ id: expect.any(String), kind: "question", tool: "ask_user", input: { question: "Ready?", choices: ["ship it", "wait"] } }]);
  });

  it("asks a multiSelect ask_user as a checkbox question, returning the picks or a system note as it came", async () => {
    const card = [{ question: "Which fruits?", multiSelect: true, options: [{ label: "Apple" }, { label: "Banana" }, { label: "Cherry" }] }];
    const args = { question: "Which fruits?", choices: ["Apple", "Banana", "Cherry"], multiSelect: true };
    const picked = person({ behavior: "answer", source: "user", message: formatQuestionAnswers(card, [["Apple", "Cherry"]]) });
    expect((await callAskUser(true, picked.ask, args)).result.content[0]!.text).toBe("Apple, Cherry");
    expect(picked.asks[0]!.input).toMatchObject({ question: "Which fruits?", questions: card });
    const lapsed = person({ behavior: "answer", source: "timeout", message: "Nobody answered in time." });
    expect((await callAskUser(true, lapsed.ask, args)).result.content[0]!.text).toBe("Nobody answered in time.");
  });

  it("reports a question nobody could be shown as an error the bot can act on", async () => {
    const gone = person({ behavior: "deny", message: "dusk bot: could not show this question to the person. Ask in your reply instead." });
    expect((await callAskUser(true, gone.ask, { question: "Which account?" })).result)
      .toEqual({ content: [{ type: "text", text: "dusk bot: could not show this question to the person. Ask in your reply instead." }], isError: true });
  });

  it("withholds an excluded question without asking anyone", async () => {
    const { asks, ask } = person({ behavior: "answer", source: "user", message: "yes" });
    expect((await callAskUser(false, ask, { question: "Must not ask" })).result.content[0]!.text).toContain("excluded");
    expect(asks).toEqual([]);
  });
});
