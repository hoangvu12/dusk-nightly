import type { WireComputer } from "../../shared/computers.ts";
import { desktopCapacity } from "../vps-capacity.ts";
import { defaultRunner, VPS_ENVIRONMENT_LABEL, vpsContainerName, vpsDockerArgs } from "../vps-computer.ts";
import { VPS_MANAGED_LABEL } from "../vps-managed-names.ts";

export type BoxTrouble = "unreachable" | "cooldown" | "full";
export interface AutoChoice { computerId: string; kind: "ssh" | "e2b"; usedAt: number }

const STAYS_MS = 15 * 60_000;

export interface AutoComputerDeps {
  computers(): WireComputer[];
  probe(boxAlias: string, botId: string): Promise<BoxTrouble | null>;
  wakeE2b(computerId: string, botId: string): Promise<void>;
  e2bActivity(computerId: string, botId: string): void;
  fellBack(botId: string, box: WireComputer, trouble: BoxTrouble, e2b: WireComputer): void;
  hostsChanged(): void;
  now?(): number;
}

export function createAutoComputer(deps: AutoComputerDeps) {
  const now = deps.now ?? Date.now;
  const choices = new Map<string, AutoChoice>();

  const choose = (botId: string, computer: WireComputer) => {
    choices.set(botId, { computerId: computer.id, kind: computer.kind, usedAt: now() });
    deps.hostsChanged();
  };

  return {
    choices: (): ReadonlyMap<string, AutoChoice> => choices,
    async settle(botId: string): Promise<void> {
      const computers = deps.computers();
      const kept = choices.get(botId);
      if (kept && now() - kept.usedAt < STAYS_MS && computers.some((computer) => computer.id === kept.computerId)) {
        kept.usedAt = now();
        if (kept.kind === "e2b") await deps.wakeE2b(kept.computerId, botId);
        return;
      }
      let first: { box: WireComputer; trouble: BoxTrouble } | undefined;
      for (const box of computers.filter((computer) => computer.kind === "ssh")) {
        const trouble = await deps.probe(box.alias, botId);
        if (!trouble) return choose(botId, box);
        first ??= { box, trouble };
      }
      const e2b = computers.find((computer) => computer.kind === "e2b");
      if (!e2b) {
        if (first) choose(botId, first.box);
        return;
      }
      await deps.wakeE2b(e2b.id, botId);
      const before = choices.get(botId);
      choose(botId, e2b);
      if (first && before?.computerId !== e2b.id) deps.fellBack(botId, first.box, first.trouble, e2b);
    },
    activity(botId: string): void {
      const choice = choices.get(botId);
      if (!choice) return;
      choice.usedAt = now();
      if (choice.kind === "e2b") deps.e2bActivity(choice.computerId, botId);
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
