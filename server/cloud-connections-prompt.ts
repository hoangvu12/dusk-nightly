// What a bot is told about the connections it reaches for that need the person, or on My Cloud another computer, read
// from this server's own state on each turn: an MCP server that needs a sign-in here, connected apps
// assigned to the bot but not connected here, an MCP server that runs on the person's computer, and what stayed on the
// computer the bots moved here from. So the bot says so in plain words, with the link that connects it.
import { setTimeout as sleep } from "node:timers/promises";

import type { ConnectorToolGrant } from "../shared/wire.ts";
import { toolkitName } from "./activity.ts";
import type { McpAuthState } from "./mcp-oauth.ts";
import { isRemoteMcpServer, mcpServerServes, parseStoredMcpServer } from "./mcp-registry.ts";
import { stayedConnectors, stayedWhyText } from "./cloud-connections-stayed.ts";

const COMPOSIO_TTL_MS = 20_000;
const TURN_WAITS_FOR_READ_MS = 3_000;
const SLUG = /^[a-z0-9_][a-z0-9_-]{0,80}$/u;

export interface ConnectionPromptSources {
  mcpServers(): Record<string, unknown> | undefined;
  mcpAuth(name: string, url: string): McpAuthState;
  /** Which of these connected apps are connected here now. */
  composioConnected(slugs: string[]): Promise<Record<string, boolean>>;
  /** The computer the bots moved here from, once a move is done. */
  movedFrom?(): string | null;
  /** The programs this Cloud has. */
  programs?(): readonly string[];
}

export type ConnectionPromptBot = { id: string; mcpServers?: string[]; composio?: boolean; connectorTools?: Record<string, ConnectorToolGrant> };

/** `origin`: My Cloud's public address, where `/?connect=<id>` opens the page that connects it; null on the person's own
 * computer, where the same lines name what is not connected right now without a link or a move. */
export function createConnectionPrompt(sources: ConnectionPromptSources, origin: string | null): (bot: ConnectionPromptBot) => Promise<string> {
  const known = new Map<string, { at: number; connected: boolean }>();
  let reading: Promise<void> | null = null;
  let failedAt = 0;
  const seenConnectedLately = (entry: { at: number; connected: boolean } | undefined) => entry?.connected === true && Date.now() - entry.at <= COMPOSIO_TTL_MS;

  async function connected(slugs: string[]): Promise<Array<[string, boolean]>> {
    const unsure = slugs.filter((slug) => !seenConnectedLately(known.get(slug)));
    if (unsure.length && !reading && Date.now() - failedAt > COMPOSIO_TTL_MS) {
      reading = sources.composioConnected(unsure)
        .then((answer) => { const at = Date.now(); for (const slug of unsure) known.set(slug, { at, connected: answer[slug] === true }); })
        .catch(() => { failedAt = Date.now(); })
        .finally(() => { reading = null; });
    }
    if (unsure.length && reading) await Promise.race([reading, sleep(TURN_WAITS_FOR_READ_MS, undefined, { ref: false })]);
    return slugs.flatMap((slug): Array<[string, boolean]> => { const entry = known.get(slug); return entry ? [[slug, entry.connected]] : []; });
  }

  const link = (id: string) => `${origin}/?connect=${encodeURIComponent(id)}`;
  const local = origin === null;

  return async (bot) => {
    const toConnect: string[] = [];
    const elsewhere = new Map<string, string[]>();
    for (const stayed of local ? [] : stayedConnectors(sources.mcpServers(), sources.programs?.() ?? [])) {
      if (!mcpServerServes(stayed, bot.id) || (bot.mcpServers !== undefined && !bot.mcpServers.includes(stayed.name))) continue;
      elsewhere.set(stayed.computer, [...elsewhere.get(stayed.computer) ?? [], `${stayed.name} (${stayedWhyText(stayed)})`]);
    }
    for (const [name, raw] of Object.entries(sources.mcpServers() ?? {})) {
      if (bot.mcpServers !== undefined && !bot.mcpServers.includes(name)) continue;
      const parsed = parseStoredMcpServer(name, raw);
      if (!parsed.ok || !parsed.server.enabled || !mcpServerServes(parsed.server, bot.id)) continue;
      const server = parsed.server;
      if (!server.runsOn && isRemoteMcpServer(server)) {
        const auth = sources.mcpAuth(name, server.url);
        if (auth === "needs-sign-in" || (auth === "none" && server.oauth)) toConnect.push(local ? name : `${name} (sign in here: ${link(`mcp:${name}`)})`);
      }
    }
    const granted = bot.composio === false ? [] : Object.keys(bot.connectorTools ?? {});
    const apps = (await connected(granted.filter((slug) => SLUG.test(slug)))).filter(([, on]) => !on).map(([slug]) => toolkitName(slug.toUpperCase()));
    if (local) {
      return [
        toConnect.length ? ` Signed out right now: the MCP server${toConnect.length > 1 ? "s" : ""} ${toConnect.join(", ")}. When a task needs one, tell the person in one line to sign in to it in dusk bot's Apps; do not try its tools until then.` : "",
        apps.length ? ` Assigned to this bot but not connected right now: ${apps.join(", ")}. Do not offer or try their tools; when a task needs one, call COMPOSIO_MANAGE_CONNECTIONS for it, which shows the person a card to connect it, and end the turn.` : "",
      ].join("");
    }
    const from = sources.movedFrom?.() ?? null;
    return [
      from ? ` You moved to My Cloud from the person's computer ${from}, with everything in dusk bot. What lives outside dusk bot stayed on ${from}: its other folders and files, passkeys, the person's own browser sessions and apps, Local VM disks and model servers on its home network. When a task needs one, use ${from} if it is lent to My Cloud and online; otherwise say in plain words that it stayed there.` : "",
      toConnect.length ? ` Not connected on My Cloud yet: ${toConnect.join("; ")}. When a task needs one, say in plain words that it needs the person once on My Cloud and give its link; do not try another way.` : "",
      apps.length ? ` Assigned to this bot but not connected on My Cloud yet: ${apps.join(", ")}. When a task needs one, call COMPOSIO_MANAGE_CONNECTIONS for it, which shows the person a card to connect it, and end the turn.` : "",
      ...[...elsewhere].map(([computer, names]) => ` Runs only on the person's computer ${computer}, not on My Cloud: ${names.join("; ")}. It worked there before the bots moved here. If a task needs one, tell the person in plain words that it stayed on ${computer} and why, not that it was never set up, and do not write your own replacement.`),
    ].join("");
  };
}
