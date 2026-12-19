const UNMARKED_SUMMARY_LINE = "Summarized this conversation while it was idle; the latest messages carry on word for word";

/** An idle summary's line in an older transcript: silent in every mode, whether the server marked it (`autoSummary`) or not. */
export function isAutoSummaryRow(message: { kind: string; autoSummary?: true; tool?: { name?: string } }): boolean {
  if (message.autoSummary) return true;
  return message.kind === "activity" && message.tool?.name === UNMARKED_SUMMARY_LINE;
}
