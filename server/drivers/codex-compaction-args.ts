// Codex has no switch for its own foreground auto-compaction (it fires by 90% of the window at the latest,
// codex-rs/protocol/src/openai_models.rs at 8aedba0c); background and after-reply compaction can be turned off.
// https://developers.openai.com/codex/config-reference/
import { parseVersionTriple, versionAtLeast, type VersionTriple } from "./acp/version-probe.ts";

/** https://github.com/openai/codex/pull/46541, first released in rust-v0.156.0 */
export const POST_TURN_COMPACTION_MIN_CODEX: VersionTriple = [0, 156, 0];
/** https://github.com/openai/codex/pull/53595, first released in rust-v0.163.0 */
export const ASYNC_COMPACTION_MIN_CODEX: VersionTriple = [0, 163, 0];

export function codexCompactionArgs(version: string | null): string[] {
  const parsed = version === null ? null : parseVersionTriple(version);
  if (parsed === null) return [];
  return [
    ...(versionAtLeast(parsed, POST_TURN_COMPACTION_MIN_CODEX) ? ["-c", "model_post_turn_compact_threshold_percent=0"] : []),
    ...(versionAtLeast(parsed, ASYNC_COMPACTION_MIN_CODEX) ? ["-c", "features.async_compaction=false"] : []),
  ];
}
