import { parseVersionTriple, versionAtLeast, type VersionTriple } from "./acp/version-probe.ts";

/** The token-sharing Responses bridge carries no hosted tool_search (Codex 0.159.0 sends none), so
 * a plan turn's MCP tools load up front. */
export function chatgptPlanCodexArgs(): string[] {
  return [
    "-c", 'model_provider="openai_chatgpt_plan"',
    "-c", 'model_providers.openai_chatgpt_plan.name="ChatGPT plan"',
    "-c", 'model_providers.openai_chatgpt_plan.base_url="https://api.openai.com/v1"',
    "-c", 'model_providers.openai_chatgpt_plan.env_key="DUSK_CHATGPT_TOKEN"',
    "-c", 'model_providers.openai_chatgpt_plan.wire_api="responses"',
    "-c", "model_providers.openai_chatgpt_plan.requires_openai_auth=false",
    "-c", "model_providers.openai_chatgpt_plan.supports_websockets=false",
    "-c", 'cli_auth_credentials_store="ephemeral"',
    "-c", "features.tool_search=false",
    "-c", "shell_environment_policy.ignore_default_excludes=false",
    // DUSK_CHATGPT_TOKEN is excluded via extendShellExclusions: a `-c exclude` here would replace the lower layers' list.
  ];
}

export function managedCodexArgs(config: { url: string }): string[] {
  // Credential stays in the instance environment, never argv or config.toml.
  // https://learn.chatgpt.com/docs/config-file/config-reference
  return [
    "-c", 'model_provider="dusk_company"',
    "-c", 'model_providers.dusk_company.name="Company"',
    "-c", `model_providers.dusk_company.base_url=${JSON.stringify(config.url)}`,
    "-c", 'model_providers.dusk_company.env_key="DUSK_COMPANY_API_KEY"',
    "-c", 'model_providers.dusk_company.wire_api="responses"',
    "-c", "model_providers.dusk_company.requires_openai_auth=false",
    "-c", 'cli_auth_credentials_store="ephemeral"',
    "-c", "shell_environment_policy.ignore_default_excludes=false",
  ];
}

// Codex has no switch for its own foreground auto-compaction (it fires by 90% of the window at the latest,
// codex-rs/protocol/src/openai_models.rs at 8aedba0c); background and after-reply compaction can be turned off.
// https://developers.openai.com/codex/config-reference/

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
