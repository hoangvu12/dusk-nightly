import { z } from "zod";

import { linkRoute } from "../device-link/route.ts";

const owned = z.object({ id: z.string().min(1), owner: z.string().min(1) });
const shown = z.unknown().optional();

export const deviceRow = z.object({ id: z.string().min(1), name: z.string(), alwaysOn: z.boolean() });

export const taskRow = z.object({
  threadId: z.string(), title: z.string(),
  createdAt: shown, updatedAt: shown, lastThreadOrderAt: shown, unread: shown, activity: shown, busy: shown, turnStartedAt: shown, waitingForTeammates: shown,
  pinned: shown, archivedAt: shown, closedBy: shown, snoozedUntil: shown, projectId: shown,
  sharedChat: shown, inbox: shown, private: shown, side: shown, openedBy: shown, parent: shown, subagent: shown, routineRunId: shown, hostedOn: shown,
});

export const botRow = owned.extend({
  name: z.string(), title: shown,
  color: shown, mascotExpression: shown, mascotBody: shown, look: shown, mascotFaceColor: shown,
  avatarUrl: shown, avatarCrop: shown, avatarZoom: shown, avatarFocusX: shown, avatarFocusY: shown,
  defaultBot: z.object({ person: z.string().optional() }).passthrough().optional(),
  movedTo: z.object({ state: z.enum(["moving", "moved"]) }).passthrough().optional(),
  sidebarHidden: z.boolean().optional(), hidden: shown, pinned: shown, section: shown, visibility: shown, createdAt: shown, modelSelection: shown,
  threadId: shown, mainThreadId: shown, unread: shown, busy: shown, activity: shown, turnStartedAt: shown,
  tasks: z.array(taskRow).optional(),
});
export const groupRow = owned.extend({
  name: z.string(), threadId: shown, memberIds: shown, dm: shown, section: shown, createdAt: shown,
  unread: shown, busyBotId: shown, busyBotIds: shown, turnStartedAt: shown, working: shown,
  tasks: z.array(taskRow).optional(),
});
export const threadRow = owned.extend({ botId: z.string().min(1), title: z.string(), hostedTask: taskRow.optional() });

export type BotRow = z.infer<typeof botRow>;
export type GroupRow = z.infer<typeof groupRow>;
export type ListedRow = BotRow | GroupRow;
export type ThreadRow = z.infer<typeof threadRow>;

export const ownRows = z.object({ bots: z.array(botRow), groups: z.array(groupRow), threads: z.array(threadRow) });
export type OwnRows = z.infer<typeof ownRows>;

export const indexView = ownRows.extend({
  version: z.number(),
  devices: z.array(deviceRow),
  order: z.array(z.string()),
  sections: z.array(z.string()),
});
export type IndexView = z.infer<typeof indexView>;

export const indexWrite = linkRoute("index-write", ownRows.extend({ device: deviceRow.omit({ id: true }) }), z.object({ version: z.number() }));
export const indexRead = linkRoute("index-read", z.object({ after: z.number(), waitMs: z.number().int().min(0).max(20_000) }), indexView);
export const indexOrder = linkRoute("index-order", z.object({ botIds: z.array(z.string().min(1)).min(1) }), z.object({ order: z.array(z.string()) }));
