import { z } from "zod";

import type { WireBot } from "../../shared/wire.ts";
import { HOME_AWAY, type SidebarOnHome } from "../home/sidebar-on-home.ts";
import { HomeOffline } from "../home/vault.ts";
import type { BotRecord, Store } from "../store.ts";
import type { TeamComputers } from "../team-computers.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface SidebarSectionRouteDeps {
  store: Store;
  teamComputers: TeamComputers;
  onHome: Pick<SidebarOnHome, "sections" | "addSection" | "changeSection">;
  maxBots: number;
  assertTeamComputerChangeIdle(before: BotRecord, after: BotRecord): void | Promise<void>;
  wireBot(bot: BotRecord): WireBot;
}

export function createSidebarSectionRoutes(deps: SidebarSectionRouteDeps): RouteHandler {
  const { store, teamComputers, onHome, assertTeamComputerChangeIdle, wireBot } = deps;
  const MAX_WORKSPACE_BOTS = deps.maxBots;
  const createSidebarSectionSchema = z.object({
    name: z.string(),
    botIds: z.array(z.string().regex(/^[\w-]+$/)).max(MAX_WORKSPACE_BOTS).default([]),
  }).strict();

  const route: RouteHandler = async ({ req, res, url, path, method, json, readBody }) => {
    if (path === "/api/sidebar-sections" && method === "GET") {
      return json(res, 200, { sections: await onHome.sections() });
    }
    if (path === "/api/sidebar-sections" && (method === "PATCH" || method === "DELETE")) {
      const section = url.searchParams.get("section")?.trim();
      if (!section) return json(res, 400, { error: "Choose a named section" });
      if (method === "DELETE" && teamComputers.forSection(section)) return json(res, 409, { error: "Unassign this section's computer before deleting the section" });
      let nextName: string | null = null;
      if (method === "PATCH") {
        const parsed = z.object({ name: z.string().trim().min(1).max(60) }).strict().safeParse(await readBody(req));
        if (!parsed.success) return json(res, 400, { error: "Section name must be 1 to 60 characters" });
        nextName = parsed.data.name;
      }
      const { sections, refused } = await onHome.changeSection(section, nextName);
      if (refused) return json(res, refused.status, { error: refused.error });
      return json(res, 200, { sections });
    }
    if (method === "PUT" && path === "/api/sidebar-sections") {
      const section = url.searchParams.get("section")?.trim();
      if (!section || !(await onHome.sections()).includes(section)) return json(res, 404, { error: "No such section" });
      const ids = z.array(z.string().regex(/^[\w-]+$/)).max(MAX_WORKSPACE_BOTS);
      const parsed = z.object({ addBotIds: ids, removeBotIds: ids }).strict().safeParse(await readBody(req));
      if (!parsed.success) return json(res, 400, { error: "Provide addBotIds and removeBotIds" });
      const checked = store.updateTeamMembers(section, parsed.data.addBotIds, parsed.data.removeBotIds, true);
      if (!checked.ok) return json(res, checked.reason === "unavailable" ? 404 : 409, { error:
        checked.reason === "chief-conflict" ? "There can be only one Chief of Staff. Change the Chief before moving this bot."
          : checked.reason === "membership-changed" ? "Section membership changed. Reopen the dialog and try again."
            : "One or more bots are unavailable" });
      for (const [botIds, destination] of [[parsed.data.addBotIds, section], [parsed.data.removeBotIds, undefined]] as const) {
        for (const id of botIds) {
          const bot = store.bot(id);
          if (bot) await assertTeamComputerChangeIdle(bot, { ...bot, section: destination });
        }
      }
      const result = store.updateTeamMembers(section, parsed.data.addBotIds, parsed.data.removeBotIds);
      if (!result.ok) return json(res, result.reason === "unavailable" ? 404 : 409, { error:
        result.reason === "chief-conflict" ? "There can be only one Chief of Staff. Change the Chief before moving this bot."
          : result.reason === "membership-changed" ? "Section membership changed. Reopen the dialog and try again."
          : "One or more bots are unavailable" });
      return json(res, 200, { sections: store.sections, bots: result.bots.map(wireBot) });
    }
    if (method === "POST" && path === "/api/sidebar-sections") {
      const parsed = createSidebarSectionSchema.safeParse(await readBody(req));
      if (!parsed.success) {
        return json(res, 400, { error: "Provide a section name and up to 100 valid botIds" });
      }
      const name = parsed.data.name.trim();
      if (name.length > 60) {
        return json(res, 400, { error: "name must be at most 60 characters" });
      }
      const botIds = [...new Set(parsed.data.botIds)];
      if (!name && !botIds.length) return json(res, 400, { error: "Section name is required" });
      const checked = store.setBotsSection(botIds, name, true);
      if (!checked.ok) return json(res, checked.reason === "unavailable" ? 404 : 409, { error: checked.reason === "chief-conflict" ? "There can be only one Chief of Staff. Choose one Chief first." : "one or more bots are unavailable" });
      if (name) await onHome.addSection(name);
      for (const botId of botIds) {
        const bot = store.bot(botId);
        if (bot) await assertTeamComputerChangeIdle(bot, { ...bot, section: name || undefined });
      }
      const result = store.setBotsSection(botIds, name);
      if (!result.ok) {
        if (result.reason === "chief-conflict") {
          return json(res, 409, {
            error: "There can be only one Chief of Staff. Choose one Chief first.",
          });
        }
        return json(res, 404, { error: "one or more bots are unavailable" });
      }
      return json(res, 200, { section: name, sections: store.sections, bots: result.bots.map(wireBot) });
    }
    return PASS;
  };
  return async (ctx) => {
    try {
      return await route(ctx);
    } catch (error) {
      if (!(error instanceof HomeOffline)) throw error;
      return ctx.json(ctx.res, 503, { error: HOME_AWAY });
    }
  };
}
