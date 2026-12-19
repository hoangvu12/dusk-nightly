import { redactSecretsInText } from "../../shared/redact.ts";
import { FILE_MAX_BYTES, SPILL_BYTES, unsavedOutput, utf8Prefix } from "../tool-output-file.ts";

export const TOOL_OUTPUT_PATH = "/api/internal/tool-output";

/** The operation already happened: saving its output must never run it again or turn it into a failed call. */
export async function savedAgentResult(text: string, save: (body: string) => Promise<unknown>, force = false): Promise<string> {
  if (!force && Buffer.byteLength(text) <= SPILL_BYTES) return text;
  const sent = utf8Prefix(text, FILE_MAX_BYTES + 1);
  try {
    const saved = await save(JSON.stringify({ text: sent, ...(force ? { force } : {}) })) as { text?: unknown } | null;
    if (typeof saved?.text !== "string") throw new Error("Invalid saved result");
    return saved.text;
  } catch {
    return unsavedOutput(redactSecretsInText(text));
  }
}
