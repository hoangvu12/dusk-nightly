/** The settings every Device reads from Home. Each Device still applies them to its own files. */
export interface AppSettings {
  /** Claude bots also load this Device's Claude Code MCP servers. */
  claudeUserMcp: boolean;
  /** Claude bots also load the skills in this Device's `~/.claude/skills`, in place. */
  claudeUserSkills: boolean;
  /** Claude bots also follow this Device's `~/.claude/CLAUDE.md` and its settings.json hooks, attribution, deny rules and env. */
  claudeUserSetup: boolean;
}

/** `GET` and `PATCH /api/app-settings`. */
export interface AppSettingsView {
  settings: AppSettings;
  /** False while Home can't be reached: `settings` are then all off. */
  available: boolean;
}
