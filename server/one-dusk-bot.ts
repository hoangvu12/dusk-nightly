import { randomUUID } from "node:crypto";

import { defaultBotPerson } from "../shared/default-bot.ts";
import type { HomeIndex } from "./home-index/device.ts";
import type { HostedBot } from "./remote-threads/persona.ts";
import type { BotRecord, Store } from "./store.ts";

export const homeElsewhere = (chosenHome: string | null, self: string): boolean => chosenHome !== null && chosenHome !== self;

export async function retireDuskBotOffHome(deps: {
  store: Pick<Store, "bots" | "bot" | "patchBot" | "deleteBot" | "messagesFor">;
  self: string;
  chosenHome(): string | null;
  index: Pick<HomeIndex, "lastRead" | "gap">;
  keepUnder(bot: HostedBot, from: BotRecord, threadIds: string[]): void;
  moveTo(botId: string, deviceId: string): void;
  holdsForHome(): boolean;
  handOver(fromBotId: string, toBotId: string): Promise<void>;
}): Promise<void> {
  const { store } = deps;
  const home = deps.chosenHome();
  if (!home || !homeElsewhere(home, deps.self)) return;
  const found = store.bots.find((bot) => bot.defaultBot && !defaultBotPerson(bot) && !bot.movedTo);
  if (!found) return;
  const view = deps.index.lastRead();
  if (!view || deps.index.gap()) return;
  const homeDusk = view.bots.find((row) => row.owner === home && row.defaultBot && !defaultBotPerson(row));
  if (!homeDusk) {
    if (view.devices.some((device) => device.id === home)) deps.moveTo(found.id, home);
    return;
  }
  if (deps.holdsForHome()) return;
  try {
    await deps.handOver(found.id, homeDusk.id);
  } catch {
    return;
  }
  const own = store.bot(found.id);
  if (!own?.defaultBot || deps.chosenHome() !== home) return;
  const used = (own.tasks ?? []).filter((task) => store.messagesFor(task.threadId).some((message) => message.role === "user")).map((task) => task.threadId);
  deps.keepUnder({ ownerDeviceId: home, botId: homeDusk.id }, own, used);
  const left = store.bot(own.id)!;
  store.patchBot(own.id, { defaultBot: undefined, chiefOfStaff: undefined, sidebarHidden: undefined, threadId: left.tasks?.[0]?.threadId ?? randomUUID() });
  store.deleteBot(own.id);
}
