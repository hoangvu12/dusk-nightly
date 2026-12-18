import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { cosine, embeddingsWanted, embedPassages, embedderSettled, warmEmbedder, wasmPrefix } from "./memory-embed.ts";

describe("local embeddings", () => {
  it("stay off under a test runner unless asked for, and off when switched off", () => {
    expect(embeddingsWanted({ VITEST: "true" })).toBe(false);
    expect(embeddingsWanted({ VITEST: "true", DUSK_MEMORY_EMBED: "1" })).toBe(true);
    expect(embeddingsWanted({ DUSK_MEMORY_EMBED: "0" })).toBe(false);
    expect(embeddingsWanted({})).toBe(true);
  });

  it("answer null, never throw, before the model is there", async () => {
    expect(await embedPassages(["anything"])).toBeNull();
  });

  // Windows loads embeddings through this prefix, and a bare C:\... path made the wasm init fail on every start.
  it("hands ort a file URL for the wasm files, with a trailing slash", () => {
    const dir = mkdtempSync(join(tmpdir(), "dusk wasm prefix #"));
    try {
      const prefix = wasmPrefix(dir);
      expect(new URL(prefix).protocol).toBe("file:");
      expect(prefix.endsWith("/")).toBe(true);
      expect(fileURLToPath(`${prefix}model_quantized.onnx`)).toBe(join(dir, "model_quantized.onnx"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Runs only where the model files were placed (DUSK_MODEL_DIR), so CI never downloads 50 MB.
  const dir = process.env.DUSK_MODEL_DIR;
  it.skipIf(!dir || !existsSync(join(dir, "model_quantized.onnx")) || process.env.DUSK_MEMORY_EMBED !== "1")("score a reworded note above unrelated ones", async () => {
    warmEmbedder();
    expect(await embedderSettled()).toBe(true);
    const [note, reworded, gym, deploys] = (await embedPassages(["The person's sister Ana lives in Pune", "Ana, the person's sister, lives in Pune", "The person goes to the gym on Fridays", "Atlas deploys to Railway"]))!;
    expect(cosine(note!, reworded!)).toBeGreaterThan(Math.max(cosine(note!, gym!), cosine(note!, deploys!)));
  });
});
