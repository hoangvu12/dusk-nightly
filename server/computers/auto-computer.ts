import { z } from "zod";

import type { WireComputer } from "../../shared/computers.ts";
import { readSavedStateOrEmpty, writeFileAtomicIfChanged } from "../atomic.ts";
import { desktopCapacity } from "../vps-capacity.ts";
import { defaultRunner, VPS_ENVIRONMENT_LABEL, vpsContainerName, vpsDockerArgs } from "../vps-computer.ts";
import { VPS_MANAGED_LABEL } from "../vps-managed-names.ts";

export type BoxTrouble = "unreachable" | "cooldown" | "full";
export type Trouble = BoxTrouble | "e2bUnusable";
const autoChoices = z.record(z.string(), z.object({ computerId: z.string(), kind: z.enum(["ssh", "e2b"]) }));
export type AutoChoice = z.infer<typeof autoChoices>[string];

export interface AutoComputerDeps {
  file: string;
  computers(): WireComputer[];
  probe(boxAlias: string, botId: string): Promise<BoxTrouble | null>;
  wakeE2b(computerId: string, botId: string): Promise<void>;
  e2bActivity(computerId: string, botId: string): void;
  fellBack(botId: string, box: WireComputer, trouble: Trouble, e2b: WireComputer): void;
  hostsChanged(): void;
}

export function createAutoComputer(deps: AutoComputerDeps) {
  const choices = new Map(Object.entries(readSavedStateOrEmpty(deps.file, autoChoices, {})));
  const save = () => writeFileAtomicIfChanged(deps.file, `${JSON.stringify(Object.fromEntries(choices), null, 2)}\n`);

  const keep = (botId: string, choice: AutoChoice): void => {
    choices.set(botId, choice);
    save();
    deps.hostsChanged();
  };
  const choose = (botId: string, computer: WireComputer): boolean => {
    const changed = choices.get(botId)?.computerId !== computer.id;
    keep(botId, { computerId: computer.id, kind: computer.kind });
    return changed;
  };

  async function boxWithRoom(boxes: WireComputer[], botId: string): Promise<{ box: WireComputer; trouble: BoxTrouble | null } | null> {
    let first: { box: WireComputer; trouble: BoxTrouble } | null = null;
    for (const box of boxes) {
      const trouble = await deps.probe(box.alias, botId);
      if (!trouble) return { box, trouble };
      first ??= { box, trouble };
    }
    return first;
  }

  return {
    choices: (): ReadonlyMap<string, AutoChoice> => choices,
    keep,
    async settle(botId: string): Promise<void> {
      const computers = deps.computers();
      const boxes = computers.filter((computer) => computer.kind === "ssh");
      const kept = computers.find((computer) => computer.id === choices.get(botId)?.computerId);
      if (kept?.kind === "e2b") {
        try {
          return await deps.wakeE2b(kept.id, botId);
        } catch (error) {
          const found = await boxWithRoom(boxes, botId);
          if (!found || found.trouble) throw error;
          if (choose(botId, found.box)) deps.fellBack(botId, found.box, "e2bUnusable", kept);
          return;
        }
      }
      const found = await boxWithRoom(kept ? [kept] : boxes, botId);
      const e2b = computers.find((computer) => computer.kind === "e2b");
      if (found && (!found.trouble || !e2b)) {
        choose(botId, found.box);
        return;
      }
      if (!e2b) return;
      await deps.wakeE2b(e2b.id, botId);
      if (choose(botId, e2b) && found?.trouble) deps.fellBack(botId, found.box, found.trouble, e2b);
    },
    activity(botId: string): void {
      const choice = choices.get(botId);
      if (choice?.kind === "e2b") deps.e2bActivity(choice.computerId, botId);
    },
    keepOnly(botIds: ReadonlySet<string>): void {
      const gone = [...choices.keys()].filter((botId) => !botIds.has(botId));
      for (const botId of gone) choices.delete(botId);
      if (gone.length) save();
    },
  };
}

export async function probeBox(boxAlias: string, botId: string, environmentId: string, docker = defaultRunner): Promise<BoxTrouble | null> {
  let memory: number;
  try {
    memory = Number((await docker(vpsDockerArgs(boxAlias, ["info", "--format", "{{.MemTotal}}"]), { timeoutMs: 30_000 })).stdout.trim());
  } catch (error) {
    return /cooldown/i.test(error instanceof Error ? error.message : String(error)) ? "cooldown" : "unreachable";
  }
  const listed = await docker(vpsDockerArgs(boxAlias, ["ps", "--filter", `label=${VPS_MANAGED_LABEL}=1`, "--format", `{{.Names}}\t{{.Label "${VPS_ENVIRONMENT_LABEL}"}}`]), { timeoutMs: 30_000 })
    .then(({ stdout }) => stdout, () => null);
  if (listed === null) return "unreachable";
  const awake = listed.split("\n").filter(Boolean).map((line) => line.split("\t"));
  const mine = vpsContainerName(botId);
  if (awake.some(([name]) => name === mine)) return null;
  if (!(memory > 0) || awake.length < desktopCapacity(memory) || awake.some(([, environment]) => environment === environmentId)) return null;
  return "full";
}
