import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { writeFileAtomicIfChanged } from "../atomic.ts";
import { botMoveRefusal } from "../bot-moves.ts";
import type { DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError, linkRoute } from "../device-link/route.ts";
import { botMemoryUpdate, type WriteTrust } from "../memory-forget.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import type { BotRecord, Store } from "../store.ts";
import { botPersona } from "../system-prompt.ts";
import { appendMemoryLog, loadMemory } from "../workspace.ts";

const SKILLS_MAX_CHARS = 16_000;

export const carriedPersona = z.object({
  botId: z.string().min(1),
  persona: z.string(),
  soul: z.string(),
  memory: z.string(),
  skills: z.array(z.object({ name: z.string(), text: z.string() })),
});
export type CarriedPersona = z.infer<typeof carriedPersona>;

const writeTrust = z.union([
  z.object({ from: z.literal("person") }),
  z.object({ from: z.literal("outside"), source: z.enum(["tool", "web", "other-bot"]), personSaid: z.array(z.string()).readonly().optional() }),
]);

const saveForPersona = linkRoute("remote-persona-memory",
  z.object({ botId: z.string().min(1), log: z.boolean(), body: z.record(z.string(), z.unknown()), trust: writeTrust, source: z.string() }),
  z.record(z.string(), z.unknown()));

const adoptedSchema = z.record(z.string(), z.object({ ownerDeviceId: z.string(), persona: carriedPersona }));
type Adopted = z.infer<typeof adoptedSchema>;

export interface PersonasDeps {
  dataDir: string;
  link: DeviceLink;
  store: Pick<Store, "bot" | "botByThread">;
  skills: { listBotSkills(bot: BotRecord): Array<{ name: string; enabled: boolean }>; readBotSkillFile(bot: BotRecord, name: string): string | null };
}

function load(file: string): Adopted {
  try {
    return adoptedSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return {};
  }
}

const statusOf = (result: Record<string, unknown>) => result.ok === true ? 200 : result.code === "conflict" || result.code === "ambiguous" ? 409 : 400;

export function createPersonas({ dataDir, link, store, skills }: PersonasDeps) {
  const file = join(dataDir, "remote-personas.json");
  const adopted = load(file);
  const save = () => writeFileAtomicIfChanged(file, `${JSON.stringify(adopted)}\n`);
  const deviceName = (id: string) => link.devices().find((device) => device.id === id)?.name ?? id;

  link.handle(saveForPersona, async ({ botId, log, body, trust, source }, caller) => {
    const bot = store.bot(botId);
    if (!bot) throw new DeviceLinkError(404, "That bot is no longer on its device.");
    const moved = botMoveRefusal(bot);
    if (moved) throw new DeviceLinkError(409, moved);
    if (bot.memoryEnabled === false) throw new DeviceLinkError(403, "Memory is turned off for this bot.");
    const from = `${source} on ${deviceName(caller.id)}`;
    return log ? appendMemoryLog(bot.id, String(body.text ?? ""), { source: from }) : botMemoryUpdate(bot.id, body, { source: from, aboutMe: null, trust });
  });

  function snapshot(bot: BotRecord): CarriedPersona {
    let room = SKILLS_MAX_CHARS;
    const carried = skills.listBotSkills(bot).filter((skill) => skill.enabled).flatMap((skill) => {
      const text = skills.readBotSkillFile(bot, skill.name);
      if (text === null || text.length > room) return [];
      room -= text.length;
      return [{ name: skill.name, text }];
    });
    return { botId: bot.id, persona: botPersona(bot), soul: bot.soul ?? "", memory: bot.memoryEnabled === false ? "" : loadMemory(bot.id)?.text ?? "", skills: carried };
  }

  function adopt(threadId: string, ownerDeviceId: string, persona: CarriedPersona): void {
    for (const id of Object.keys(adopted)) if (!store.botByThread(id)) delete adopted[id];
    adopted[threadId] = { ownerDeviceId, persona };
    save();
  }

  function of(threadId: string): { persona: string; soul: string; memory: string; skills: string } | undefined {
    const held = adopted[threadId];
    if (!held) return undefined;
    const owner = deviceName(held.ownerDeviceId);
    const { persona, soul, memory, skills: carried } = held.persona;
    return {
      persona: `${persona} You started this thread from ${owner}, where you live, and it runs on this device for you.`,
      soul,
      memory: ` Your memory lives on ${owner}. memory_update and memory_log save there; when ${owner} is offline they report the note as not saved, so put it in your result instead.` +
        (memory ? `\n\nYour memory (MEMORY.md, as it was when this thread started; older and topic notes stay on ${owner}):\n${memory}` : ""),
      skills: carried.length ? `\n\nYour skills (from ${owner}). If one fits the task, follow it:\n${carried.map((skill) => `<skill name=${JSON.stringify(skill.name)}>\n${skill.text.trim()}\n</skill>`).join("\n")}` : "",
    };
  }

  const memoryRoutes = (scope: { threadId: string; trust(): WriteTrust; source(): string; readBody(): Promise<Record<string, unknown>> }): RouteHandler =>
    async ({ res, path, method, json }) => {
      const held = adopted[scope.threadId];
      if (!held || method !== "POST" || (path !== "/api/internal/memory" && path !== "/api/internal/memory/log")) return PASS;
      const body = await scope.readBody();
      if (typeof body.forBotId === "string" && body.forBotId.trim()) return json(res, 400, { error: "From a thread on another device you can save only to your own memory." });
      const owner = deviceName(held.ownerDeviceId);
      try {
        const result = await link.call(held.ownerDeviceId, saveForPersona, { botId: held.persona.botId, log: path.endsWith("/log"), body, trust: scope.trust(), source: scope.source() });
        return json(res, statusOf(result), result);
      } catch (error) {
        if (!(error instanceof DeviceLinkError)) throw error;
        const why = error.status === 504 || error.status === 503 ? `${owner}, where your memory lives, is offline` : `${owner} refused it: ${error.message}`;
        return json(res, 502, { error: `Not saved: ${why.replace(/\.$/, "")}. Put this in your result instead.` });
      }
    };

  return { snapshot, adopt, of, memoryRoutes };
}

export type Personas = ReturnType<typeof createPersonas>;
