import { expect, it, vi } from "vitest";
import { savedAgentResult } from "./agents-result.ts";

it("leaves small results unchanged without saving", async () => {
  const save = vi.fn();
  expect(await savedAgentResult("original result", save)).toBe("original result");
  expect(save).not.toHaveBeenCalled();
});

it("hands a large result to the harness and returns what it says", async () => {
  const save = vi.fn().mockResolvedValue({ text: "[Full output saved to /x/agent-tools/a.txt]" });
  const text = "y".repeat(30_000);
  expect(await savedAgentResult(text, save)).toBe("[Full output saved to /x/agent-tools/a.txt]");
  expect(JSON.parse(save.mock.calls[0]![0])).toEqual({ text });
});

it("saves even a small result when the call asked for a file", async () => {
  const save = vi.fn().mockResolvedValue({ text: "[Output written to /x/agent-tools/a.txt]" });
  expect(await savedAgentResult("tiny", save, true)).toBe("[Output written to /x/agent-tools/a.txt]");
  expect(JSON.parse(save.mock.calls[0]![0])).toEqual({ text: "tiny", force: true });
});

it.each([null, {}, { text: 3 }])("shows a redacted preview and never runs the tool again when saving fails: %j", async (saved) => {
  const secret = `ghp_${"x".repeat(30)}`;
  const save = vi.fn().mockResolvedValue(saved);
  const reply = await savedAgentResult(`${secret}\n${"🌱".repeat(10_000)}`, save);
  expect(save).toHaveBeenCalledTimes(1);
  expect(reply).toContain("could not be saved");
  expect(reply).toContain("The tool was not run again");
  expect(reply).not.toContain(secret);
  expect(Buffer.byteLength(reply)).toBeLessThan(16_300);
  expect(Buffer.from(reply).toString()).toBe(reply);
});
