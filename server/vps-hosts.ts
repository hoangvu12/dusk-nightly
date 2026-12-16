// Which VPS host a bot's computer lives on: the app-wide SSH alias, or the bot's own.
import { isValidSshAlias, vpsSshAlias, type AppConfig } from "./config.ts";
import { e2bBotHost, isSandboxPerBotAlias } from "./e2b-hosts.ts";

/** A bot's own SSH alias wins over the default; both are validated the same way. */
export function vpsSshAliasForBot(cfg: AppConfig, bot: { id?: string; vpsAlias?: string } | null | undefined): string | null {
  if (!isValidSshAlias(bot?.vpsAlias)) return vpsSshAlias(cfg);
  return bot.id && isSandboxPerBotAlias(bot.vpsAlias) ? e2bBotHost(bot.vpsAlias, bot.id) : bot.vpsAlias;
}

/** A config scoped to one bot's VPS alias, shaped for the vps-computer calls. */
export function vpsConfigForBot(cfg: AppConfig, bot: { id?: string; vpsAlias?: string } | null | undefined): AppConfig {
  const sshAlias = vpsSshAliasForBot(cfg, bot);
  return sshAlias ? { vps: { sshAlias } } : {};
}

/** Every alias this installation can hold VPS computers on: the default first, then each bot's own. */
export function vpsAliasesInPlay(cfg: AppConfig, bots: ReadonlyArray<{ vpsAlias?: string }>): string[] {
  const aliases = new Set<string>();
  const primary = vpsSshAlias(cfg);
  if (primary) aliases.add(primary);
  for (const bot of bots) {
    if (isValidSshAlias(bot.vpsAlias) && !isSandboxPerBotAlias(bot.vpsAlias)) aliases.add(bot.vpsAlias);
  }
  return [...aliases];
}
