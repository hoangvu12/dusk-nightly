import { z } from "zod";

import type { DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError, linkRoute } from "../device-link/route.ts";
import { workOriginSchema, type WorkOrigin } from "../peer-provenance.ts";
import { conversationLanguage, serverLine } from "../server-lines.ts";
import { queueSteeredMessage } from "../steer-queue.ts";
import type { BotRecord, Store } from "../store.ts";

type Parent = { botId: string; threadId: string };

export interface ThreadFamilies {
  started: ReadonlyArray<{ threadId: string; deviceId: string; parent: Parent }>;
  hosted: ReadonlyArray<{ threadId: string; botId: string; parentDeviceId: string; parent: Parent }>;
}

export const threadMessage = linkRoute("thread-message",
  z.object({
    from: z.object({ botId: z.string().min(1), botName: z.string(), threadId: z.string().min(1), label: z.string(), device: z.string() }),
    toThreadId: z.string().min(1),
    siblingOf: z.string().min(1).optional(),
    text: z.string().trim().min(1).max(100_000),
    origin: workOriginSchema,
  }),
  z.object({ label: z.string(), device: z.string(), running: z.boolean() }));

type Sent = z.output<typeof threadMessage.output>;
type Relation = "parent" | "child" | "sibling";

const FROM: Record<Relation, string> = { parent: "your parent thread", child: "your child thread", sibling: "your sibling thread" };

const notFamily = (threadId: string) =>
  `Thread ${threadId} is not in this thread's family. A thread can message only its parent, the threads it started on other devices, and its siblings (the other threads its parent started there).`;

export interface ThreadMessagesDeps {
  link: DeviceLink;
  store: Pick<Store, "bot" | "taskByThread" | "appendMessage" | "groupByThread">;
  roomReply(groupId: string, threadId: string, botId: string, text: string): boolean;
  families: ThreadFamilies;
  threadBusy(botId: string, threadId: string): boolean;
  drainQueue(): void;
}

export function createThreadMessages({ link, store, families, threadBusy, drainQueue, roomReply }: ThreadMessagesDeps) {
  const here = () => link.devices()[0]!.name;
  const label = (botId: string, threadId: string) => {
    const room = store.groupByThread(threadId);
    if (room) return `#${room.name}`;
    const task = store.taskByThread(botId, threadId);
    return task ? `#${task.title}` : `@${store.bot(botId)?.name ?? botId}`;
  };

  function deliver(botId: string, threadId: string, relation: Relation, input: z.output<typeof threadMessage.input>): Sent {
    const bot = store.bot(botId);
    const room = store.groupByThread(threadId);
    if (!bot || (!room?.memberIds.includes(botId) && !store.taskByThread(botId, threadId) && bot.threadId !== threadId)) throw new DeviceLinkError(404, `Thread ${threadId} was deleted.`);
    const { from } = input;
    const text = `From ${FROM[relation]} ${from.label} on ${from.device} [thread id: ${from.threadId}]:\n\n${input.text}`;
    if (room) return { label: `#${room.name}`, device: here(), running: roomReply(room.id, threadId, botId, text) };
    const running = threadBusy(botId, threadId);
    queueSteeredMessage(botId, threadId, text, {
      peerAsk: { botId: from.botId, name: from.botName },
      origin: input.origin,
      prompt: `${text}\n\n(This comes from another thread of the same work, not the person's words. To answer it, call message_thread with thread id ${from.threadId}.)`,
    });
    drainQueue();
    return { label: label(botId, threadId), device: here(), running };
  }

  link.handle(threadMessage, async (input, caller) => {
    const toChild = families.hosted.find((record) => record.threadId === input.toThreadId && record.parentDeviceId === caller.id && record.parent.threadId === (input.siblingOf ?? input.from.threadId));
    if (toChild) return deliver(toChild.botId, toChild.threadId, input.siblingOf ? "sibling" : "parent", input);
    const sender = input.siblingOf ? undefined : families.started.find((record) => record.threadId === input.from.threadId && record.deviceId === caller.id);
    if (sender && input.toThreadId === sender.parent.threadId) return deliver(sender.parent.botId, sender.parent.threadId, "child", input);
    const sibling = sender && families.started.find((record) => record.threadId === input.toThreadId && record.threadId !== sender.threadId
      && record.parent.botId === sender.parent.botId && record.parent.threadId === sender.parent.threadId);
    if (sibling) return link.call(sibling.deviceId, threadMessage, { ...input, siblingOf: sender.parent.threadId });
    throw new DeviceLinkError(403, notFamily(input.toThreadId));
  });

  async function send(from: BotRecord, fromThreadId: string, origin: WorkOrigin, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
    const toThreadId = typeof body.thread_id === "string" ? body.thread_id.trim() : "";
    const text = typeof body.message === "string" ? body.message.trim() : "";
    if (!toThreadId || !text) return { status: 400, body: { error: "thread_id and message are required" } };
    const child = families.started.find((record) => record.threadId === toThreadId && record.parent.botId === from.id && record.parent.threadId === fromThreadId);
    const deviceId = child?.deviceId ?? families.hosted.find((record) => record.threadId === fromThreadId && record.botId === from.id)?.parentDeviceId;
    if (!deviceId) return { status: 403, body: { error: notFamily(toThreadId) } };
    let sent: Sent;
    try {
      sent = await link.call(deviceId, threadMessage, {
        from: { botId: from.id, botName: from.name, threadId: fromThreadId, label: label(from.id, fromThreadId), device: here() },
        toThreadId, text, origin: origin.kind === "user" ? { kind: "user", request: origin.request } : origin,
      });
    } catch (error) {
      if (!(error instanceof DeviceLinkError)) throw error;
      return { status: error.status === 403 || error.status === 404 ? error.status : 502, body: { error: error.message } };
    }
    store.appendMessage(fromThreadId, {
      role: "bot", kind: "activity",
      tool: { name: serverLine(conversationLanguage(fromThreadId), "server.threadMessages.sent", { thread: sent.label, device: sent.device }), ok: true },
    });
    return { status: 200, body: sent };
  }

  return { send };
}
