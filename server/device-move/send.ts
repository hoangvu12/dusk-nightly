import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";

import { createCloudSend, type CloudSendSession } from "../../electron/cloud-send.mjs";
import { readSavedStateOrEmpty, writeFileAtomic } from "../atomic.ts";
import { botMoveRefusal, createBotMoves, type BotMovesDeps } from "../bot-moves.ts";
import type { AutoChoice } from "../computers/auto-computer.ts";
import { whyNotOnline, type DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError } from "../device-link/route.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import { moveAbandon, moveBegin, moveDone, movePart, moveRequest } from "./link-routes.ts";
import { leaveForGood, type LeaveDeps, type MovedOutEntries } from "./moved-out.ts";
import { openSelfApi, type SelfSessions } from "./self-api.ts";

export interface SendDeps extends Omit<BotMovesDeps, "now" | "store"> {
  store: BotMovesDeps["store"] & LeaveDeps["store"];
  movedOut: MovedOutEntries;
  link: Pick<DeviceLink, "id" | "devices" | "call">;
  sessions: SelfSessions;
  loopbackUrl: string;
  dataDir: string;
  autoChoice(botId: string): AutoChoice | undefined;
}

const PART_BYTES = 512 * 1024;
const REQUEST_MS = 120_000;
const CHECK_PASSES = 3;
const BUSY_POLL_MS = 2_000;
const BUSY_WAIT_MS = 120_000;
const RETRY_MS = 30_000;
const DEVICE_SEEN_MS = 2_000;

const journalSchema = z.record(z.string(), z.object({ to: z.string(), name: z.string(), phase: z.enum(["copy", "switch", "abandon"]) }));
type Journal = z.infer<typeof journalSchema>;
export type MoveView = { state: "moving" | "moved" | "failed"; device: { id: string; name: string }; error?: string };

const sentence = (error: unknown) => (error instanceof Error && error.message.trim() ? error.message.trim().slice(0, 300) : "The move stopped.");

export function createDeviceMoveSender(deps: SendDeps): { routes: RouteHandler; moveDuskTo(bot: string, deviceId: string): void } {
  const file = join(deps.dataDir, "device-moves-out.json");
  const journal: Journal = readSavedStateOrEmpty(file, journalSchema, {});
  const save = () => writeFileAtomic(file, `${JSON.stringify(journal)}\n`, { mode: 0o600 });
  const outcomes = new Map<string, MoveView>();
  const running = new Set<string>();
  const duskFailedTo = new Map<string, string>();
  const moves = createBotMoves({ ...deps, duskMoves: true });

  function failFastSession(to: string, bot: string): CloudSendSession & { lost(): DeviceLinkError | null } {
    let lost: DeviceLinkError | null = null;
    const call: typeof deps.link.call = async (...args) => {
      if (lost) throw lost;
      try { return await deps.link.call(...args); } catch (error) {
        if (error instanceof DeviceLinkError && error.status === 504) lost = error;
        throw error;
      }
    };
    const request = async (input: { method: string; route: string; json?: unknown; bytes?: string; upload?: string; type?: string }) => {
      const answer = await call(to, moveRequest, { bot, ...input, method: input.method as "GET" }, { timeoutMs: REQUEST_MS });
      return { status: answer.status, ok: answer.status >= 200 && answer.status < 300, body: answer.body as any };
    };
    const staged = async (method: string, route: string, data: Buffer, type: string) => {
      const upload = randomUUID();
      for (let offset = 0; offset < data.length; offset += PART_BYTES) {
        await call(to, movePart, { bot, upload, offset, data: data.subarray(offset, offset + PART_BYTES).toString("base64") }, { timeoutMs: REQUEST_MS });
      }
      return request({ method, route, upload, type });
    };
    return {
      lost: () => lost,
      call: (method, route, body) => {
        if (body === undefined) return request({ method, route });
        const text = Buffer.from(JSON.stringify(body));
        return text.length <= PART_BYTES ? request({ method, route, json: body }) : staged(method, route, text, "application/json");
      },
      upload: (route, bytes, type) => bytes.length <= PART_BYTES
        ? request({ method: "POST", route, bytes: Buffer.from(bytes).toString("base64"), type })
        : staged("POST", route, Buffer.from(bytes), type),
      close: async () => {},
    };
  }

  async function hold(bot: string, team: { id: string; name: string }): Promise<void> {
    for (const deadline = Date.now() + BUSY_WAIT_MS; ;) {
      const answer = await moves.hold(bot, team);
      if ("movedTo" in answer) return;
      if ("refused" in answer) throw new Error(answer.refused);
      if (Date.now() > deadline) throw new Error(`${answer.busy} kept working, so it did not move. Try again when it is done.`);
      await new Promise((resolve) => setTimeout(resolve, BUSY_POLL_MS));
    }
  }

  function settle(bot: string, view: MoveView): void {
    delete journal[bot];
    save();
    outcomes.set(bot, view);
  }

  async function abandon(bot: string): Promise<void> {
    const move = journal[bot]!;
    try {
      await deps.link.call(move.to, moveAbandon, { bot }, { timeoutMs: REQUEST_MS });
      delete journal[bot];
      save();
    } catch {
      journal[bot] = { ...move, phase: "abandon" };
      save();
    }
  }

  async function failed(bot: string, error: unknown): Promise<void> {
    const move = journal[bot]!;
    await moves.release(bot);
    console.warn(`device move: ${bot} did not move to ${move.name}: ${sentence(error)}`);
    outcomes.set(bot, { state: "failed", device: { id: move.to, name: move.name }, error: sentence(error) });
    await abandon(bot);
  }

  async function finish(bot: string): Promise<void> {
    const move = journal[bot]!;
    const team = { id: move.to, name: move.name };
    const record = deps.store.bot(bot);
    const on = (record?.movedTo?.held ?? []).filter((key) => key.startsWith("routine:"));
    const computer = { computer: record?.computer, vpsAlias: record?.vpsAlias, auto: deps.autoChoice(bot) };
    try {
      await deps.link.call(move.to, moveDone, { bot, on, computer }, { timeoutMs: REQUEST_MS });
    } catch (error) {
      const arrivalGone = error instanceof DeviceLinkError && error.status === 409;
      if (arrivalGone) return failed(bot, error);
      return;
    }
    if (record) leaveForGood(deps, record, move.to, Date.now());
    settle(bot, { state: "moved", device: team });
  }

  async function run(bot: string): Promise<void> {
    const move = journal[bot]!;
    const team = { id: move.to, name: move.name };
    const self = openSelfApi(deps.loopbackUrl, deps.sessions);
    try {
      await deps.link.call(move.to, moveBegin, { bot }, { timeoutMs: REQUEST_MS });
      const link = failFastSession(move.to, bot);
      const engine = createCloudSend({
        local: (route, init) => self.fetch(init?.method ?? "GET", route),
        cloud: {
          origin: () => `http://${move.to}`,
          asleep: () => false,
          read: async (route) => { const answer = await link.call("GET", route); return Response.json(answer.body, { status: answer.status }); },
          open: async () => link,
        },
        handoff: async () => { throw new Error("A bot moving between devices carries no secrets."); },
        store: { read: () => null, write: () => {} },
        bot,
      });
      await engine.send({ reason: "move" });
      const gone = link.lost();
      if (gone) throw gone;
      await hold(bot, team);
      await engine.send({ reason: "move", final: true });
      let report = await engine.check();
      for (let pass = 1; !report.ok && pass < CHECK_PASSES; pass++) {
        await engine.send({ reason: "move", final: true });
        report = await engine.check();
      }
      if (!report.ok) throw new Error(`Some of the bot did not reach ${team.name}.`);
    } catch (error) {
      return failed(bot, error);
    } finally {
      self.close();
    }
    journal[bot] = { ...move, phase: "switch" };
    save();
    await finish(bot);
  }

  const go = (bot: string, work: () => Promise<void>) => {
    if (running.has(bot)) return;
    running.add(bot);
    void work().catch((error: unknown) => console.error(`device move: ${sentence(error)}`)).finally(() => running.delete(bot));
  };

  for (const [bot, move] of Object.entries(journal)) {
    if (move.phase !== "copy") continue;
    go(bot, async () => { await moves.release(bot); await abandon(bot); });
  }
  setInterval(() => {
    for (const [bot, deviceId] of duskFailedTo) if (!deps.link.devices().some((device) => device.id === deviceId && device.online)) duskFailedTo.delete(bot);
  }, DEVICE_SEEN_MS).unref();
  setInterval(() => {
    for (const [bot, move] of Object.entries(journal)) {
      if (move.phase === "abandon") go(bot, () => abandon(bot));
      else if (move.phase === "switch") go(bot, () => finish(bot));
    }
  }, RETRY_MS).unref();

  const view = (bot: string): MoveView | null => {
    const move = journal[bot];
    return move && move.phase !== "abandon" ? { state: "moving", device: { id: move.to, name: move.name } } : outcomes.get(bot) ?? null;
  };

  const begin = (bot: string, device: { id: string; name: string }, after = () => {}) => {
    journal[bot] = { to: device.id, name: device.name, phase: "copy" };
    save();
    outcomes.delete(bot);
    go(bot, async () => { await run(bot); after(); });
  };

  const moveDuskTo = (bot: string, deviceId: string) => {
    if (duskFailedTo.get(bot) === deviceId) return;
    const device = deps.link.devices().find((candidate) => candidate.id === deviceId && candidate.online);
    if (device && !journal[bot] && !running.has(bot)) begin(bot, device, () => { if (outcomes.get(bot)?.state === "failed") duskFailedTo.set(bot, deviceId); });
  };

  const routes: RouteHandler = async ({ req, res, path, method, json, readBody }) => {
    const bot = /^\/api\/device-moves\/([\w-]{1,128})$/u.exec(path)?.[1];
    if (!bot) return PASS;
    if (method === "GET") return json(res, 200, { move: view(bot) });
    if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    const asked = z.object({ deviceId: z.string().min(1).max(128) }).safeParse(await readBody(req, 4_096));
    if (!asked.success) return json(res, 400, { error: "send { deviceId }" });
    const record = deps.store.bot(bot);
    if (!record) return json(res, 404, { error: "No such bot." });
    const device = deps.link.devices().find((candidate) => candidate.id === asked.data.deviceId);
    if (!device) return json(res, 404, { error: "No such device." });
    if (device.self) return json(res, 400, { error: `${record.name} is on ${device.name} already.` });
    if (!device.online) return json(res, 409, { error: `${whyNotOnline(device)} A bot moves only to a device dusk can reach.` });
    if (record.defaultBot) return json(res, 409, { error: `${record.name} is this device's own bot, so it stays here.` });
    const refusal = journal[bot] && journal[bot].phase !== "abandon" ? `${record.name} is moving to ${journal[bot].name}.` : botMoveRefusal(record);
    if (refusal) return json(res, 409, { error: refusal });
    begin(bot, device);
    return json(res, 202, { move: view(bot) });
  };
  return { routes, moveDuskTo };
}
