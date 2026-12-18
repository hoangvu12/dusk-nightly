import { z } from "zod";

import { reorderStable } from "../../shared/bot-order.ts";
import { ago, type WireDevice } from "../../shared/device-link.ts";
import { offlineState, whyNotOnline, type DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError, linkRoute } from "../device-link/route.ts";
import { indexRead, type BotRow } from "../home-index/rows.ts";
import { hasAuthority, peerAllowed, peerStatus, reachablePeers, resolveTeammate, type LookedAfterBy, type PeerStatus, type RosterMember } from "../peer-roster.ts";
import { chiefLevel } from "../chief-level.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import type { BotRecord } from "../store.ts";

const LIST_DEADLINE_MS = 3_000;
const ONE_DEADLINE_MS = 5_000;

const MANAGED_BOT_FIELDS = [
  "name", "title", "description", "soul", "color", "replyStyle", "voice", "speakReplies", "voiceNotes", "notifications",
  "modelSelection", "fallback", "helperModel", "limitMode", "compactAt", "freshSession", "cacheKeepWarm",
  "memoryEnabled", "memoryUpkeep", "suggestions", "browser", "xResearch", "recordBrowserSteps", "cwd", "section", "pinned", "hidden",
] as const;

const now = z.object({
  id: z.string(), name: z.string(), title: z.string().optional(), hidden: z.boolean().optional(), visibility: z.unknown().optional(), section: z.string().optional(),
  defaultBot: z.object({ person: z.string().optional() }).optional(), chiefOfStaff: z.boolean().optional(),
  status: z.enum(["available", "working", "waiting-on-user", "not-responding", "unavailable"]), threads: z.number(), since: z.number().optional(), thread: z.string().optional(),
  model: z.string().optional(), runsCommands: z.boolean(),
});
type Now = z.infer<typeof now>;

const engine = z.object({ id: z.string(), name: z.string(), state: z.string(), models: z.array(z.string()), effort: z.array(z.string()).optional() });
const detail = z.object({
  now, settings: z.record(z.string(), z.unknown()), skills: z.array(z.string()), mcpServers: z.array(z.string()),
  openThreads: z.number(), automations: z.number(), engines: z.array(engine),
});
type Detail = z.infer<typeof detail>;

export const botsNow = linkRoute("bots-now", z.object({}), z.object({ bots: z.array(now) }));
export const botNow = linkRoute("bot-now", z.object({ botId: z.string().min(1) }), detail);

export interface Engine { instanceId: string; displayName: string; snapshot: { state: string }; models: unknown; capabilities?: { effortLevels?: readonly string[] } }

export interface BotDirectoryDeps {
  link: Pick<DeviceLink, "id" | "name" | "devices" | "call" | "handle">;
  home(): string | null;
  bots(): BotRecord[];
  runsCommands(bot: BotRecord): boolean;
  routableElsewhere(botId: string): boolean;
  skills(bot: BotRecord): string[];
  mcpServers(bot: BotRecord): string[];
  approvalMode(bot: BotRecord): string;
  automations(botId: string): number;
  engines(): Promise<readonly Engine[]>;
}

type Member = RosterMember & { owner: string; device: string; now?: Now; offline?: string; chiefOfStaff?: boolean };

const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const shown = (value: unknown): string => value === undefined ? "default" : JSON.stringify(value).slice(0, 200);

function nowOf(bot: BotRecord, runsCommands: boolean): Now {
  const tasks = bot.tasks ?? [];
  const busy = tasks.filter((task) => task.busy).sort((a, b) => (b.turnStartedAt ?? 0) - (a.turnStartedAt ?? 0));
  const status = peerStatus(bot.activity, bot.busy);
  const waiting = tasks.find((task) => task.activity === "waiting-on-you");
  const started = busy.map((task) => task.turnStartedAt).filter((at): at is number => at !== undefined);
  const lastActive = Math.max(0, ...tasks.map((task) => task.updatedAt ?? task.createdAt));
  const since = status === "working" ? (started.length ? Math.min(...started) : undefined) : status === "waiting-on-user" ? waiting?.updatedAt : status === "available" && lastActive ? lastActive : undefined;
  const thread = status === "working" ? busy[0]?.title : status === "waiting-on-user" ? waiting?.title : undefined;
  return {
    id: bot.id, name: bot.name, ...(bot.title ? { title: bot.title } : {}), ...(bot.hidden ? { hidden: true } : {}), visibility: bot.visibility, ...(bot.section ? { section: bot.section } : {}),
    ...(bot.defaultBot ? { defaultBot: bot.defaultBot } : {}), ...(bot.chiefOfStaff ? { chiefOfStaff: true } : {}),
    status, threads: busy.length, ...(since !== undefined ? { since } : {}), ...(thread ? { thread } : {}), model: bot.modelSelection.model, runsCommands,
  };
}

const STATE_WORDS: Record<PeerStatus, string> = {
  available: "idle", working: "working", "waiting-on-user": "waiting on the person", "not-responding": "not responding", unavailable: "can't run: needs setup",
};

function stateText(one: Pick<Now, "status" | "threads" | "since" | "thread">, at = Date.now()): string {
  const words = one.status === "working" && one.threads > 1 ? `working in ${one.threads} threads` : STATE_WORDS[one.status];
  return `${words}${one.since !== undefined ? ` since ${ago(one.since, at)}` : ""}${one.thread ? ` on "${one.thread}"` : ""}`;
}

function engineWire(one: Engine): z.infer<typeof engine> {
  const options = (one.models as { options?: Array<{ id?: unknown }> } | null)?.options ?? [];
  return {
    id: one.instanceId, name: one.displayName, state: one.snapshot.state,
    models: options.map((option) => option.id).filter((id): id is string => typeof id === "string").slice(0, 24),
    ...(one.capabilities?.effortLevels?.length ? { effort: [...one.capabilities.effortLevels] } : {}),
  };
}

function detailText(member: Pick<Member, "id" | "name" | "device">, read: Detail): string {
  const { now: at, settings } = read;
  const settingLines = [...MANAGED_BOT_FIELDS, "computer", "approvalMode"].map((field) => `${field}: ${shown(settings[field])}`);
  const engines = read.engines.map((one) => `- ${one.name} (instanceId ${one.id}, ${one.state}): ${one.models.join(", ") || "its default model"}${one.effort ? `; effort ${one.effort.join("/")}` : ""}`);
  return [
    `@${read.now.name} (id ${member.id}) on ${member.device}: ${stateText(at)}`,
    `open threads: ${read.openThreads} · automations: ${read.automations}`,
    `skills on: ${read.skills.join(", ") || "none"}`,
    `MCP servers on: ${read.mcpServers.join(", ") || "none"}`,
    ...settingLines,
    "",
    `Engines on ${member.device} for modelSelection {instanceId, model, effort}:`,
    ...engines,
  ].join("\n");
}

export function createBotDirectory(deps: BotDirectoryDeps) {
  const { link } = deps;
  const deviceName = (id: string, fallback?: string) => link.devices().find((one) => one.id === id)?.name ?? fallback ?? id;

  const here = (): Member[] => deps.bots().map((bot) => ({ ...bot, owner: link.id, device: link.name, now: nowOf(bot, deps.runsCommands(bot)) }));
  const localDetail = (bot: BotRecord): Promise<Detail> => deps.engines().then((engines) => ({
    now: nowOf(bot, deps.runsCommands(bot)),
    settings: { ...Object.fromEntries(MANAGED_BOT_FIELDS.map((field) => [field, (bot as unknown as Record<string, unknown>)[field]])), computer: bot.computer ?? "auto", approvalMode: deps.approvalMode(bot) },
    skills: deps.skills(bot), mcpServers: deps.mcpServers(bot),
    openThreads: (bot.tasks ?? []).filter((task) => !task.archivedAt && !task.closedBy).length, automations: deps.automations(bot.id),
    engines: engines.map(engineWire),
  }));

  link.handle(botsNow, async () => ({ bots: here().map((member) => member.now!) }));
  link.handle(botNow, async ({ botId }) => {
    const bot = deps.bots().find((one) => one.id === botId);
    if (!bot) throw new DeviceLinkError(404, `That bot doesn't run on ${link.name} now.`);
    return await localDetail(bot);
  });

  async function askNow(device: WireDevice): Promise<Now[] | string> {
    if (!device.online) return offlineState(device);
    try {
      return (await link.call(device.id, botsNow, {}, { timeoutMs: LIST_DEADLINE_MS })).bots;
    } catch (error) {
      return error instanceof DeviceLinkError && error.status < 500 ? `${device.name} refused: ${error.message}` : `${device.name} didn't answer in ${LIST_DEADLINE_MS / 1_000} s`;
    }
  }

  const fromNow = (owner: string, device: string, one: Now): Member => ({ ...one, owner, device, now: one });

  async function directory(status: boolean): Promise<{ members: Member[]; incomplete?: string }> {
    const local = here();
    const others = link.devices().filter((one) => !one.self);
    if (!others.length) return { members: local };
    const home = deps.home();
    const view = home ? await link.call(home, indexRead, { after: 0, waitMs: 0 }, { timeoutMs: LIST_DEADLINE_MS }).catch(() => null) : null;
    if (!view) {
      const answers = await Promise.all(others.filter((one) => one.online).map(async (device) => ({ device, read: await askNow(device) })));
      const members = answers.flatMap(({ device, read }) => (typeof read === "string" ? [] : read.map((one) => fromNow(device.id, device.name, one))));
      return { members: [...local, ...members], incomplete: "Home unreachable, bots on offline Devices not shown" };
    }
    const rows = view.bots.filter((row) => row.owner !== link.id && !local.some((bot) => bot.id === row.id) && row.movedTo?.state !== "moved");
    const owners = [...new Set(rows.map((row) => row.owner))];
    const reads = new Map(status ? await Promise.all(owners.map(async (owner) => {
      const device = others.find((one) => one.id === owner) ?? { id: owner, name: view.devices.find((one) => one.id === owner)?.name ?? owner, online: false, alwaysOn: false, self: false };
      return [owner, await askNow(device)] as const;
    })) : []);
    const fromRow = (row: BotRow): Member => {
      const read = reads.get(row.owner);
      const device = deviceName(row.owner, view.devices.find((one) => one.id === row.owner)?.name);
      const listed = typeof read === "object" ? read.find((one) => one.id === row.id) : undefined;
      return {
        id: row.id, owner: row.owner, device, name: text(row.name) ?? row.id, title: text(row.title), hidden: row.hidden === true, section: text(row.section), visibility: row.visibility,
        defaultBot: row.defaultBot as Member["defaultBot"], ...(listed ? { now: listed, chiefOfStaff: listed.chiefOfStaff } : {}),
        ...(typeof read === "string" ? { offline: read } : read && !listed ? { offline: `not listed on ${device} now` } : {}),
      };
    };
    const added = [...reads].flatMap(([owner, read]) => (typeof read === "string" ? [] : read.filter((one) => !rows.some((row) => row.id === one.id))
      .map((one) => fromNow(owner, deviceName(owner), one))));
    return { members: reorderStable([...local, ...rows.map(fromRow), ...added], view.order) };
  }

  function named(from: BotRecord, members: readonly Member[], raw: string): Member | string {
    const sameAudience = (bot: Member) => peerAllowed({ visibility: from.visibility }, bot);
    const byId = members.find((bot) => bot.id === raw);
    if (byId) return sameAudience(byId) ? byId : `@${byId.name} is seen by different people than you, so read it in its own settings.`;
    const matches = members.filter((bot) => sameAudience(bot) && bot.name.trim().toLowerCase() === raw.toLowerCase());
    if (matches.length === 1) return matches[0]!;
    return matches.length ? `${matches.length} bots are named "${raw}": pass the id from list_bots.` : `No bot "${raw}": pass an id from list_bots.`;
  }

  async function getBot(from: BotRecord, raw: string | undefined): Promise<{ status: number; text: string }> {
    const wanted = raw?.trim();
    const target = !wanted || wanted === from.id ? { ...from, owner: link.id, device: link.name } : named(from, (await directory(false)).members, wanted);
    if (typeof target === "string") return { status: 404, text: target };
    const local = target.owner === link.id ? deps.bots().find((bot) => bot.id === target.id) : undefined;
    if (local) return { status: 200, text: detailText(target, await localDetail(local)) };
    const device = link.devices().find((one) => one.id === target.owner);
    if (!device?.online) return { status: 503, text: `${whyNotOnline(device ?? { name: target.device })} ${target.name} runs there, so its settings can't be read now.` };
    try {
      return { status: 200, text: detailText(target, await link.call(device.id, botNow, { botId: target.id }, { timeoutMs: ONE_DEADLINE_MS })) };
    } catch (error) {
      if (error instanceof DeviceLinkError && error.status < 500) return { status: 502, text: `${device.name}: ${error.message}` };
      return { status: 504, text: `${device.name} didn't answer in ${ONE_DEADLINE_MS / 1_000} s, so ${target.name}'s settings can't be read now.` };
    }
  }

  return {
    async resolver(from: RosterMember, explain: (name: string) => { where: string } | { hint: string } | null, lookedAfterBy: LookedAfterBy) {
      const { members } = await directory(false);
      return (raw: string): { id: string } | { error: string } => {
        const resolved = resolveTeammate(members, from, raw, explain, lookedAfterBy);
        if ("error" in resolved) return resolved;
        const member = members.find((bot) => bot.id === resolved.id)!;
        if (member.owner === link.id || deps.routableElsewhere(member.id)) return resolved;
        return { error: `${member.name} runs on ${member.device}, but Home can't be reached, so nothing was sent. Tell the person; it can be sent once Home answers.` };
      };
    },
    async automationsElsewhere(from: RosterMember, raw: unknown): Promise<string | null> {
      if (typeof raw !== "string" || !raw.trim()) return null;
      const members = reachablePeers((await directory(false)).members, from).filter((bot) => bot.owner !== link.id);
      const resolved = resolveTeammate(members, from, raw.trim());
      const member = "id" in resolved ? members.find((bot) => bot.id === resolved.id) : undefined;
      return member ? `${member.name} runs on ${member.device}; automations there aren't reachable yet. Hand it the work with coordinate_bots, or tell the person to set it up there.` : null;
    },
    internalRoutes(from: BotRecord): RouteHandler {
      return async ({ res, url, path, method, json }) => {
        if (method !== "GET") return PASS;
        if (path === "/api/internal/bot") {
          const read = await getBot(from, url.searchParams.get("bot") ?? undefined);
          return json(res, read.status, read.status === 200 ? { text: read.text } : { error: read.text });
        }
        if (path !== "/api/internal/agents") return PASS;
        const { members, incomplete } = await directory(true);
        const bots = reachablePeers(members, from).map((member) => {
          const { id, name, title, device, owner, now: at, offline, chiefOfStaff } = member;
          return {
            id, name, ...(title ? { title } : {}), device, online: owner === link.id || offline === undefined, ...(chiefOfStaff ? { chiefOfStaff: true } : {}),
            ...(chiefLevel(from) && !hasAuthority(from, member) ? { othersTeam: true } : {}),
            state: at ? stateText(at) : offline, ...(at ? { status: at.status, busy: at.status === "working", model: at.model, runsCommands: at.runsCommands } : {}),
          };
        });
        return json(res, 200, { bots, ...(incomplete ? { incomplete } : {}) });
      };
    },
  };
}
