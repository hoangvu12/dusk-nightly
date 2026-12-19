import { z } from "zod";

import { botMoveRefusal } from "../bot-moves.ts";
import { livesOn, type MovedOutEntries } from "../device-move/moved-out.ts";
import type { McpServerSpec, RemoteMcpSpec } from "../contracts.ts";
import { onlineDevice, whyNotOnline, type DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError, linkRoute } from "../device-link/route.ts";
import { aboutOwner } from "../memory-facts.ts";
import { botScope, userScope } from "../memory-library.ts";
import { memoryProjection, memoryRecall, memoryUpdate, type MemoryTurn } from "../memory-library-tools.ts";
import type { WriteTrust } from "../memory-trust.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import type { BotRecord, Store } from "../store.ts";
import { botPersona } from "../system-prompt.ts";

const SKILLS_MAX_CHARS = 16_000;

export const hostedBot = z.object({ ownerDeviceId: z.string().min(1), botId: z.string().min(1) });
export type HostedBot = z.infer<typeof hostedBot>;

const writeTrust = z.union([
  z.object({ from: z.literal("person") }),
  z.object({ from: z.literal("outside"), source: z.enum(["tool", "web", "other-bot"]), personSaid: z.array(z.string()).readonly().optional() }),
]);

const saveForPersona = linkRoute("remote-persona-memory",
  z.object({ botId: z.string().min(1), body: z.record(z.string(), z.unknown()), trust: writeTrust }),
  z.record(z.string(), z.unknown()));

const recallForPersona = linkRoute("remote-persona-recall",
  z.object({ botId: z.string().min(1), ask: z.object({ query: z.string().optional(), path: z.string().optional(), within: z.string().optional(), limit: z.number().optional() }) }),
  z.object({ text: z.string(), isError: z.literal(true).optional() }));

const readPersona = linkRoute("remote-persona-read",
  z.object({ botId: z.string().min(1) }),
  z.object({
    name: z.string(), persona: z.string(), soul: z.string(), memory: z.string(), skills: z.array(z.object({ name: z.string(), text: z.string() })),
    mcp: z.record(z.string(), z.object({ type: z.enum(["http", "sse"]), url: z.string(), headers: z.record(z.string(), z.string()) })),
    apps: z.object({ composio: z.boolean().optional(), connectorTools: z.custom<BotRecord["connectorTools"]>().optional(), connectorScopes: z.custom<BotRecord["connectorScopes"]>().optional() }),
  }));

type ReadPersona = z.output<typeof readPersona.output>;
type BotApps = Pick<BotRecord, "composio" | "connectorTools" | "connectorScopes">;
export interface TurnPersona { name?: string; persona: string; soul: string; memory: string; skills: string; mcp: Record<string, RemoteMcpSpec>; apps: BotApps }

export interface PersonasDeps {
  link: DeviceLink;
  store: Pick<Store, "ownBot">;
  movedOut: Pick<MovedOutEntries, "get">;
  skills: { listBotSkills(bot: BotRecord): Array<{ name: string; enabled: boolean }>; readBotSkillFile(bot: BotRecord, name: string): string | null };
  mcp(bot: BotRecord): Promise<Record<string, McpServerSpec>>;
}

const PLAIN: TurnPersona = { persona: "You run one task another device sent here.", soul: "", memory: "", skills: "", mcp: {}, apps: {} };

const statusOf = (result: Record<string, unknown>) => result.ok === true ? 200 : 400;
const hostedTurn = (bot: Pick<BotRecord, "id" | "name">, trust: WriteTrust): MemoryTurn =>
  ({ scope: botScope(bot.id), shared: userScope(aboutOwner()), writer: { id: bot.id, name: bot.name }, trust, profileWrites: false });

export function createPersonas({ link, store, movedOut, skills, mcp }: PersonasDeps, hosted: (threadId: string) => { bot?: HostedBot; plain?: boolean } | undefined) {
  const deviceName = (id: string) => link.devices().find((device) => device.id === id)?.name ?? id;
  const away = (id: string) => whyNotOnline(link.devices().find((device) => device.id === id) ?? { name: id }).replace(/\.$/, "");
  const thisTurn = new Map<string, TurnPersona>();

  function ownBot(botId: string): BotRecord {
    const bot = store.ownBot(botId);
    const gone = bot ? null : movedOut.get(botId);
    if (gone) throw new DeviceLinkError(409, livesOn(gone, deviceName(gone.to)));
    if (!bot) throw new DeviceLinkError(404, "That bot is no longer on its device.");
    const moved = botMoveRefusal(bot);
    if (moved) throw new DeviceLinkError(409, moved);
    return bot;
  }

  link.handle(saveForPersona, async ({ botId, body, trust }) => {
    const bot = ownBot(botId);
    if (bot.memoryEnabled === false) throw new DeviceLinkError(403, "Memory is turned off for this bot.");
    return memoryUpdate(hostedTurn(bot, trust), body);
  });

  link.handle(recallForPersona, async ({ botId, ask }) => {
    const bot = ownBot(botId);
    if (bot.memoryEnabled === false) throw new DeviceLinkError(403, "Memory is turned off for this bot.");
    return memoryRecall(hostedTurn(bot, { from: "person" }), ask);
  });

  link.handle(readPersona, async ({ botId }) => {
    const bot = ownBot(botId);
    let room = SKILLS_MAX_CHARS;
    const enabled = skills.listBotSkills(bot).filter((skill) => skill.enabled).flatMap((skill) => {
      const text = skills.readBotSkillFile(bot, skill.name);
      if (text === null || text.length > room) return [];
      room -= text.length;
      return [{ name: skill.name, text }];
    });
    return {
      name: bot.name, persona: botPersona(bot), soul: bot.soul ?? "", memory: bot.memoryEnabled === false ? "" : memoryProjection(hostedTurn(bot, { from: "person" }), { tools: true }), skills: enabled,
      mcp: Object.fromEntries(Object.entries(await mcp(bot)).filter((entry): entry is [string, RemoteMcpSpec] => "url" in entry[1])),
      apps: { composio: bot.composio, connectorTools: bot.connectorTools, connectorScopes: bot.connectorScopes },
    };
  });

  function shown(owner: string, { name, persona, soul, memory, skills: enabled, mcp, apps }: ReadPersona): TurnPersona {
    return {
      name, mcp, apps,
      persona: `${persona} This thread runs on this device for you; you live on ${owner}.`,
      soul,
      memory: memory ? `${memory}\n\nYour memory lives on ${owner}: when it is offline, memory_update reports a fact as not saved, so put it in your result instead.` : "",
      skills: enabled.length ? `\n\nYour skills (from ${owner}). If one fits the task, follow it:\n${enabled.map((skill) => `<skill name=${JSON.stringify(skill.name)}>\n${skill.text.trim()}\n</skill>`).join("\n")}` : "",
    };
  }

  const unreadable = (ownerId: string, error: DeviceLinkError) => {
    const why = error.status === 504 || error.status === 503 ? away(ownerId) : `${deviceName(ownerId)} refused it: ${error.message.replace(/\.$/, "")}`;
    return Object.assign(new Error(`the bot's instructions and memory can't be read: ${why}`), { status: 409 });
  };

  function assertOwnerOnline(threadId: string): void {
    const record = hosted(threadId);
    if (!record?.bot || record.plain) return;
    const device = onlineDevice(link, record.bot.ownerDeviceId);
    if (device instanceof DeviceLinkError) throw unreadable(record.bot.ownerDeviceId, device);
  }

  async function read(threadId: string): Promise<void> {
    const record = hosted(threadId);
    if (!record?.bot || record.plain) return;
    const { bot } = record;
    const owner = deviceName(bot.ownerDeviceId);
    try {
      thisTurn.set(threadId, shown(owner, await link.call(bot.ownerDeviceId, readPersona, { botId: bot.botId })));
    } catch (error) {
      if (!(error instanceof DeviceLinkError)) throw error;
      throw unreadable(bot.ownerDeviceId, error);
    }
  }

  function of(threadId: string): TurnPersona | undefined {
    const record = hosted(threadId);
    if (!record?.bot) return undefined;
    return record.plain ? PLAIN : thisTurn.get(threadId);
  }

  const memoryRoutes = (scope: { threadId: string; trust(): WriteTrust; readBody(): Promise<Record<string, unknown>> }): RouteHandler =>
    async ({ res, url, path, method, json }) => {
      const record = hosted(scope.threadId);
      const recall = method === "GET" && path === "/api/internal/memory/recall";
      if (!record?.bot || !(recall || (method === "POST" && path === "/api/internal/memory"))) return PASS;
      if (record.plain) return json(res, 400, { error: "A plain thread keeps no memory. Put this in your result instead." });
      const owner = deviceName(record.bot.ownerDeviceId);
      try {
        if (recall) {
          const limit = url.searchParams.get("limit");
          const ask = { ...Object.fromEntries((["query", "path", "within"] as const).flatMap((key) => url.searchParams.get(key) ? [[key, url.searchParams.get(key)!]] : [])), ...(limit ? { limit: Number(limit) } : {}) };
          const found = await link.call(record.bot.ownerDeviceId, recallForPersona, { botId: record.bot.botId, ask });
          return json(res, found.isError ? 400 : 200, found.isError ? { error: found.text } : { text: found.text });
        }
        const result = await link.call(record.bot.ownerDeviceId, saveForPersona, { botId: record.bot.botId, body: await scope.readBody(), trust: scope.trust() });
        return json(res, statusOf(result), result);
      } catch (error) {
        if (!(error instanceof DeviceLinkError)) throw error;
        const why = error.status === 504 || error.status === 503 ? `your memory lives on ${owner}, and ${away(record.bot.ownerDeviceId)}` : `${owner} refused it: ${error.message}`;
        return json(res, 502, { error: `Not done: ${why.replace(/\.$/, "")}. Put this in your result instead.` });
      }
    };

  return { assertOwnerOnline, read, of, memoryRoutes };
}
