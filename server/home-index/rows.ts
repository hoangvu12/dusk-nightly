import { z } from "zod";

import { linkRoute } from "../device-link/route.ts";

const owned = z.object({ id: z.string().min(1), owner: z.string().min(1) });

export const deviceRow = z.object({ id: z.string().min(1), name: z.string(), alwaysOn: z.boolean() });
export const listedRow = owned.passthrough();
export const threadRow = owned.extend({ botId: z.string().min(1), title: z.string(), hostedTask: z.object({ threadId: z.string() }).passthrough().optional() });

export type DeviceRow = z.infer<typeof deviceRow>;
export type ListedRow = z.infer<typeof listedRow>;
export type ThreadRow = z.infer<typeof threadRow>;

export const ownRows = z.object({ bots: z.array(listedRow), groups: z.array(listedRow), threads: z.array(threadRow) });
export type OwnRows = z.infer<typeof ownRows>;

const botRow = owned.extend({
  defaultBot: z.object({ person: z.string().optional() }).passthrough().optional(),
  movedTo: z.object({ state: z.enum(["moving", "moved"]) }).passthrough().optional(),
}).passthrough();

export const indexView = ownRows.extend({
  bots: z.array(botRow),
  version: z.number(),
  devices: z.array(deviceRow),
  order: z.array(z.string()),
  sections: z.array(z.string()),
});
export type IndexView = z.infer<typeof indexView>;

export const indexWrite = linkRoute("index-write", ownRows.extend({ device: deviceRow.omit({ id: true }) }), z.object({ version: z.number() }));
export const indexRead = linkRoute("index-read", z.object({ after: z.number(), waitMs: z.number().int().min(0).max(20_000) }), indexView);
export const indexOrder = linkRoute("index-order", z.object({ botIds: z.array(z.string().min(1)).min(1) }), z.object({ order: z.array(z.string()) }));
