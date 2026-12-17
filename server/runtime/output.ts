export type OutputSchema = Record<string, unknown>;

export const SUBMIT_OUTPUT_TOOL = "submit_output";
export const OUTPUT_CORRECTIONS = 2;
export const OWED_OUTPUT_NOTE = `Your turn ended without an accepted result. Do not redo the work: call \`${SUBMIT_OUTPUT_TOOL}\` now with the result of what you did.`;
export const NOT_ASKED_FOR_OUTPUT = "This turn was not asked for a result. Reply in your message instead.";

export function outputInstructions(schema: OutputSchema): string {
  return [
    "A program reads the result of this turn, not a person.",
    `When the work is done, call the \`${SUBMIT_OUTPUT_TOOL}\` tool once with \`json\` set to JSON text matching this JSON Schema:`,
    JSON.stringify(schema),
    "If you could not finish, still submit, with the fields that say so. A rejected submission names what did not fit: correct it and submit again.",
  ].join("\n");
}
