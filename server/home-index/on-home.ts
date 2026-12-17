import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { reorderStable } from "../../shared/bot-order.ts";
import { writeFileAtomicIfChanged } from "../atomic.ts";
import type { DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError } from "../device-link/route.ts";
import type { Store } from "../store.ts";
import { deviceRow, indexOrder, indexRead, indexWrite, ownRows, type IndexView } from "./rows.ts";

const savedSchema = z.object({
  term: z.number().optional(),
  devices: z.record(z.string(), deviceRow).default({}),
  owned: z.record(z.string(), ownRows.extend({ at: z.number() })).default({}),
  order: z.array(z.string()).optional(),
});
type Saved = z.infer<typeof savedSchema>;

const oldRanks = z.record(z.string(), z.object({ rank: z.number() }));

function load(dataDir: string): Saved {
  let saved: Saved;
  try {
    saved = savedSchema.parse(JSON.parse(readFileSync(join(dataDir, "index.json"), "utf8")));
  } catch {
    saved = savedSchema.parse({});
  }
  const ranksFile = join(dataDir, "bot-order.json");
  if (!saved.order && existsSync(ranksFile)) {
    try {
      const ranks = oldRanks.parse(JSON.parse(readFileSync(ranksFile, "utf8")));
      saved.order = Object.keys(ranks).sort((a, b) => ranks[a]!.rank - ranks[b]!.rank || a.localeCompare(b));
    } catch {}
  }
  return saved;
}

const firstById = <T extends { id: string }>(rows: T[]): T[] => {
  const seen = new Set<string>();
  return rows.filter((row) => !seen.has(row.id) && Boolean(seen.add(row.id)));
};

export function serveIndexOnHome(deps: { dataDir: string; link: DeviceLink; isHome(): boolean; homeChosenAt(): number; store: Pick<Store, "sections" | "onChange"> }): void {
  const { link, store } = deps;
  const saved = load(deps.dataDir);
  const waiting = new Set<() => void>();
  let version = Date.now();

  const bump = () => {
    version = Math.max(version + 1, Date.now());
    writeFileAtomicIfChanged(join(deps.dataDir, "index.json"), `${JSON.stringify(saved)}\n`);
    for (const wake of waiting) wake();
  };
  const homeOnly = () => {
    if (!deps.isHome()) throw new DeviceLinkError(409, `${link.name} is not Home.`);
    if (saved.term === deps.homeChosenAt()) return;
    Object.assign(saved, { term: deps.homeChosenAt(), devices: {}, owned: {} });
    bump();
  };

  const view = (): IndexView => {
    const newestFirst = Object.values(saved.owned).sort((a, b) => b.at - a.at);
    return {
      version,
      devices: Object.values(saved.devices),
      bots: firstById(newestFirst.flatMap((one) => one.bots)),
      groups: firstById(newestFirst.flatMap((one) => one.groups)),
      threads: firstById(newestFirst.flatMap((one) => one.threads)),
      order: saved.order ?? [],
      sections: store.sections,
    };
  };

  store.onChange((change) => { if (change.type === "sections" && deps.isHome()) bump(); });

  link.handle(indexWrite, async ({ device, ...rows }, caller) => {
    homeOnly();
    const foreign = [...rows.bots, ...rows.groups, ...rows.threads].find((row) => row.owner !== caller.id);
    if (foreign) throw new DeviceLinkError(403, `${device.name} may write rows only for what it owns, not ${foreign.id}.`);
    const row = { id: caller.id, ...device };
    const { at: _at, ...before } = saved.owned[caller.id] ?? { at: 0 };
    if (JSON.stringify([saved.devices[caller.id], before]) !== JSON.stringify([row, rows])) {
      saved.devices[caller.id] = row;
      saved.owned[caller.id] = { ...rows, at: Date.now() };
      bump();
    }
    return { version };
  });

  link.handle(indexRead, async ({ after, waitMs }) => {
    homeOnly();
    if (version <= after && waitMs > 0) {
      await new Promise<void>((resolve) => {
        const wake = () => { waiting.delete(wake); clearTimeout(timer); resolve(); };
        const timer = setTimeout(wake, waitMs);
        waiting.add(wake);
      });
    }
    return view();
  });

  link.handle(indexOrder, async ({ botIds }) => {
    homeOnly();
    const listed = view().bots;
    const unknown = botIds.find((id) => !listed.some((bot) => bot.id === id));
    if (unknown) throw new DeviceLinkError(400, `unknown bot: ${unknown}`);
    const ranked = reorderStable(listed, saved.order ?? []);
    saved.order = reorderStable(ranked, botIds).map((bot) => bot.id);
    bump();
    return { order: saved.order };
  });
}
