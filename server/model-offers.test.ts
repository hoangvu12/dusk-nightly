import { describe, expect, it } from "vitest";
import { offeredModel } from "./model-offers.ts";

const pi = { instanceId: "pi", models: { default: "iroha/claude/opus-5", options: [
  { id: "iroha/gpt/gpt-6.3-astra" }, { id: "iroha/gpt/gpt-6.3-mini" }, { id: "iroha/gemini/gemini-4-neon" }, { id: "iroha/claude/opus-5" },
  { id: "other/gpt/gpt-6.3-mini" }, ...Array.from({ length: 12 }, (_, i) => ({ id: `iroha/local/llama-${i}` })),
] } };

describe("offeredModel", () => {
  it("takes an offered id as it is", () => {
    expect(offeredModel(pi, "iroha/gpt/gpt-6.3-astra")).toEqual({ ok: true, model: "iroha/gpt/gpt-6.3-astra" });
  });

  it("takes an id that is one offered id without its provider prefix", () => {
    expect(offeredModel(pi, "gpt/gpt-6.3-astra")).toEqual({ ok: true, model: "iroha/gpt/gpt-6.3-astra" });
    expect(offeredModel(pi, "gemini-4-neon")).toEqual({ ok: true, model: "iroha/gemini/gemini-4-neon" });
  });

  it("refuses an id two offered ids end with, naming both", () => {
    const refused = offeredModel(pi, "gpt/gpt-6.3-mini");
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.error).toBe('model "gpt/gpt-6.3-mini" could be "iroha/gpt/gpt-6.3-mini" or "other/gpt/gpt-6.3-mini" on instance "pi": use one of these ids');
  });

  it("refuses an unknown id with at most ten offered ids, the closest first", () => {
    const refused = offeredModel(pi, "gpt-6.3-astro");
    expect(refused.ok).toBe(false);
    const error = !refused.ok ? refused.error : "";
    expect(error.startsWith('model "gpt-6.3-astro" is not offered by instance "pi"; it offers "iroha/gpt/gpt-6.3-astra", ')).toBe(true);
    expect(error.match(/"iroha\/|"other\//g)).toHaveLength(10);
  });
});
