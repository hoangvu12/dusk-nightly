import { join } from "node:path";
import { z } from "zod";

import type { HomeView } from "../../shared/home.ts";
import { readSavedStateOrEmpty, writeFileAtomicIfChanged } from "../atomic.ts";
import type { DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError, linkRoute } from "../device-link/route.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import type { AgreedVersions, SharedDoc } from "./docs.ts";
import { createSealer } from "./seal.ts";
import type { HomeState } from "./vault.ts";

export const SYNC_MS = 2_000;

const choice = z.object({ home: z.string().nullable(), at: z.number() });
const homeWhich = linkRoute("home-which", z.object({}), choice);
const homeSet = linkRoute("home-set", z.object({ home: z.string().min(1), at: z.number() }), choice);
export const homePull = linkRoute("home-pull", z.object({ key: z.string(), versions: z.record(z.string(), z.number()) }),
  choice.extend({ key: z.string(), docs: z.record(z.string(), z.object({ version: z.number(), sealed: z.string() })) }));
const seenSchema = z.record(z.string(), z.string());
const homePush = linkRoute("home-push",
  z.object({ key: z.string(), docs: z.record(z.string(), z.object({ sealed: z.string(), seen: seenSchema.nullable() })) }),
  z.object({ docs: z.record(z.string(), z.object({ version: z.number(), taken: z.enum(["replaced", "merged", "refused", "later"]) })) }));

const stateSchema = z.object({
  home: z.string().nullable().default(null),
  at: z.number().default(0),
  versions: z.record(z.string(), z.number()).default({}),
  agreed: z.record(z.string(), z.string()).default({}),
  seen: z.record(z.string(), seenSchema).default({}),
  pending: z.record(z.string(), z.object({ stamp: z.string() })).default({}),
  joinedHome: z.array(z.string()).default([]),
});
type State = z.infer<typeof stateSchema>;

const load = (file: string): State => readSavedStateOrEmpty(file, stateSchema, stateSchema.parse({}));

export const savedHome = (dataDir: string): string | null => load(join(dataDir, "home.json")).home;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function startHome(deps: { dataDir: string; link: DeviceLink; docs: SharedDoc[]; tookOver?(previousHome: string): Promise<void>; now?(): number }): { routes: RouteHandler; state(): HomeState; home(): string | null; chosenAt(): number; holdsForHome(): boolean } {
  const { link, docs } = deps;
  const now = deps.now ?? Date.now;
  const file = join(deps.dataDir, "home.json");
  const state = load(file);
  const sealer = createSealer();
  let reachable = false;

  const save = () => writeFileAtomicIfChanged(file, `${JSON.stringify(state, null, 2)}\n`);
  const isHome = () => state.home === link.id;
  const stampOf = (doc: SharedDoc) => { try { return doc.stamp(); } catch { return null; } };
  const readOf = (doc: SharedDoc) => { try { return { value: doc.read() }; } catch { return null; } };

  function notice(): void {
    for (const doc of docs) {
      const stamp = stampOf(doc);
      if (stamp === null) continue;
      if (stamp === state.agreed[doc.name]) { delete state.pending[doc.name]; continue; }
      if (isHome()) {
        state.versions[doc.name] = (state.versions[doc.name] ?? 0) + 1;
        state.agreed[doc.name] = stamp;
      } else if (doc.handToHome) delete state.pending[doc.name];
      else state.pending[doc.name] = { stamp };
    }
  }

  function adopt(home: string | null, at: number): boolean {
    if (at <= state.at || home === state.home) return false;
    Object.assign(state, { home, at, versions: {}, agreed: {}, seen: {}, pending: {}, joinedHome: [] });
    reachable = false;
    save();
    return true;
  }

  async function become(previous: string | null): Promise<void> {
    if (previous && previous !== link.id) {
      const answer = await link.call(previous, homePull, { key: sealer.publicKey, versions: {} }, { timeoutMs: 15_000 }).catch(() => null);
      for (const doc of docs) {
        const sent = answer?.docs[doc.name];
        const own = readOf(doc);
        if (!sent || !own) continue;
        try {
          const merged = doc.merge(sealer.open(sent.sealed, answer!.key), own.value);
          if (!same(merged, own.value)) doc.write(merged);
        } catch (error) {
          console.warn(`home: could not take ${doc.name} from the previous Home: ${(error as Error).message}`);
        }
      }
      await deps.tookOver?.(previous);
    }
    notice();
    save();
  }

  async function choose(home: string, at: number): Promise<void> {
    const previous = state.home;
    if (adopt(home, at) && home === link.id) await become(previous);
  }

  async function askPeers(): Promise<void> {
    const peers = link.devices().filter((peer) => !peer.self && peer.online);
    const answers = await Promise.all(peers.map((peer) => link.call(peer.id, homeWhich, {}, { timeoutMs: 2_000 }).catch(() => null)));
    const newest = answers.reduce<{ home: string; at: number } | null>((best, answer) =>
      (answer?.home && answer.at > (best?.at ?? state.at) ? { home: answer.home, at: answer.at } : best), null);
    if (newest) await choose(newest.home, newest.at);
  }

  async function sync(home: string): Promise<void> {
    const versions = { ...state.versions, ...Object.fromEntries(docs.filter((doc) => doc.handToHome).map((doc) => [doc.name, Number.MAX_SAFE_INTEGER])) };
    const answer = await link.call(home, homePull, { key: sealer.publicKey, versions }, { timeoutMs: 10_000 }).catch(() => null);
    reachable = answer !== null;
    if (!answer || state.home !== home) return;
    if (answer.home !== home) return void (answer.home && await choose(answer.home, answer.at));
    notice();
    for (const doc of docs) {
      const sent = answer.docs[doc.name];
      if (!sent || doc.handToHome || state.pending[doc.name] || !state.joinedHome.includes(doc.name)) continue;
      try {
        const value = sealer.open(sent.sealed, answer.key);
        doc.write(value);
        if (doc.seen) state.seen[doc.name] = doc.seen(value);
      } catch (error) {
        console.warn(`home: could not keep Home's ${doc.name}: ${(error as Error).message}`);
        continue;
      }
      state.versions[doc.name] = sent.version;
      state.agreed[doc.name] = stampOf(doc) ?? "";
    }
    const outgoing: z.input<typeof homePush.input>["docs"] = {};
    const sentStamps: Record<string, string> = {};
    const sentSeen: Record<string, AgreedVersions> = {};
    const handedOver = new Set<string>();
    for (const doc of docs) {
      const change = state.pending[doc.name];
      const own = (doc.handToHome ? doc.handToHome.heldHere() : change) && readOf(doc);
      if (!own) continue;
      outgoing[doc.name] = { sealed: sealer.seal(own.value, answer.key), seen: state.joinedHome.includes(doc.name) ? state.seen[doc.name] ?? {} : null };
      if (doc.handToHome) { handedOver.add(doc.name); continue; }
      sentStamps[doc.name] = change!.stamp;
      if (doc.seen) sentSeen[doc.name] = doc.seen(own.value);
    }
    if (Object.keys(outgoing).length) {
      const pushed = await link.call(home, homePush, { key: sealer.publicKey, docs: outgoing }).catch(() => null);
      reachable = pushed !== null;
      if (!pushed || state.home !== home) return;
      for (const [name, result] of Object.entries(pushed.docs)) {
        if (result.taken === "later") continue;
        if (handedOver.has(name)) {
          if (result.taken !== "refused") docs.find((doc) => doc.name === name)!.handToHome!.clearHere();
          continue;
        }
        if (state.pending[name]?.stamp === sentStamps[name]) delete state.pending[name];
        state.agreed[name] = sentStamps[name]!;
        if (!state.joinedHome.includes(name)) state.joinedHome.push(name);
        if (result.taken !== "refused" && sentSeen[name]) state.seen[name] = sentSeen[name];
        if (result.taken === "replaced") state.versions[name] = result.version;
      }
    }
    save();
  }

  async function tick(): Promise<void> {
    if (!state.home || isHome() || !reachable) await askPeers();
    if (isHome()) {
      notice();
      save();
    } else if (state.home) await sync(state.home);
  }

  link.handle(homeWhich, async () => ({ home: state.home, at: state.at }));
  link.handle(homeSet, async ({ home, at }) => {
    await choose(home, at);
    return { home: state.home, at: state.at };
  });
  link.handle(homePull, async ({ key, versions }) => {
    const out: Record<string, { version: number; sealed: string }> = {};
    if (isHome()) {
      notice();
      save();
      for (const doc of docs) {
        const version = state.versions[doc.name] ?? 0;
        const own = version > (versions[doc.name] ?? 0) ? readOf(doc) : null;
        if (own) out[doc.name] = { version, sealed: sealer.seal(own.value, key) };
      }
    }
    return { home: state.home, at: state.at, key: sealer.publicKey, docs: out };
  });
  link.handle(homePush, async ({ key, docs: sent }) => {
    if (!isHome()) throw new DeviceLinkError(409, "This device is not Home.");
    notice();
    const out: Record<string, { version: number; taken: "replaced" | "merged" | "refused" | "later" }> = {};
    for (const doc of docs) {
      const change = sent[doc.name];
      if (!change) continue;
      const version = state.versions[doc.name] ?? 0;
      const here = readOf(doc);
      if (!here || !version) { out[doc.name] = { version, taken: "later" }; continue; }
      const value = sealer.open(change.sealed, key);
      try {
        const next = doc.merge(here.value, value, change.seen ?? undefined);
        if (!same(next, here.value)) {
          doc.write(next);
          state.versions[doc.name] = version + 1;
          state.agreed[doc.name] = stampOf(doc) ?? "";
        }
      } catch (error) {
        console.warn(`home: could not take a change to ${doc.name}: ${(error as Error).message}`);
        out[doc.name] = { version, taken: "refused" };
        continue;
      }
      out[doc.name] = { version: state.versions[doc.name]!, taken: same(readOf(doc)?.value, value) ? "replaced" : "merged" };
    }
    save();
    return { docs: out };
  });

  const loop = async () => {
    await tick().catch((error: unknown) => console.warn(`home: sync failed: ${(error as Error).message}`));
    setTimeout(() => void loop(), SYNC_MS).unref();
  };
  void loop();

  const view = (): HomeView => ({
    home: state.home,
    reachable: isHome() || (state.home !== null && reachable),
    devices: link.devices(),
  });

  return {
    state: () => ({ home: state.home, isHome: isHome() }),
    home: () => state.home,
    chosenAt: () => state.at,
    holdsForHome: () => docs.some((doc) => doc.handToHome?.heldHere()),
    routes: async ({ req, res, path, method, json, readBody }) => {
      if (path !== "/api/home") return PASS;
      if (method === "GET") return json(res, 200, view());
      if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
      const body = z.object({ home: z.string().min(1) }).safeParse(await readBody(req, 4_096));
      if (!body.success) return json(res, 400, { error: "send {home}" });
      const target = link.devices().find((one) => one.id === body.data.home);
      if (!target) return json(res, 404, { error: "No such device." });
      if (target.id === state.home) return json(res, 200, view());
      const at = Math.max(now(), state.at + 1);
      if (!target.self) {
        try {
          await link.call(target.id, homeSet, { home: target.id, at });
        } catch {
          return json(res, 502, { error: `${target.name} did not answer, so Home did not change.` });
        }
      }
      await choose(target.id, at);
      const others = link.devices().filter((one) => !one.self && one.online && one.id !== target.id);
      await Promise.allSettled(others.map((one) => link.call(one.id, homeSet, { home: target.id, at }, { timeoutMs: 10_000 })));
      return json(res, 200, view());
    },
  };
}
