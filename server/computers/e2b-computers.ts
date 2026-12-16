import { rmSync } from "node:fs";
import { join } from "node:path";

import { E2B_COMPUTER_ALIAS_PREFIX } from "../../shared/computers.ts";
import { createE2bSandboxes, type E2bSandboxes } from "../e2b-sandboxes.ts";
import { e2bBotHost } from "../computer-hosts.ts";

export type SandboxPlan = "keep" | "pause" | "leave" | "remove";

export interface E2bComputersDeps {
  dataDir: string;
  apiKey(computerId: string): string | null;
  hostsChanged(): void;
}

export function createE2bComputers(deps: E2bComputersDeps) {
  const sandboxes = new Map<string, E2bSandboxes>();
  const fakeApi = process.env.DUSK_E2B_API_URL;
  const dirOf = (computerId: string) => join(deps.dataDir, "e2b", computerId);

  const of = (computerId: string): E2bSandboxes => {
    let found = sandboxes.get(computerId);
    if (!found) {
      found = createE2bSandboxes({
        dir: dirOf(computerId),
        apiKey: () => deps.apiKey(computerId) ?? "",
        hostFor: (botId) => e2bBotHost(`${E2B_COMPUTER_ALIAS_PREFIX}${computerId}`, botId),
        tags: { duskComputer: computerId },
        ...(fakeApi ? { endpoints: { apiUrl: fakeApi, sandboxUrl: fakeApi } } : {}),
      });
      found.start();
      sandboxes.set(computerId, found);
    }
    return found;
  };

  return {
    async wake(computerId: string, botId: string): Promise<void> {
      await of(computerId).wake(botId);
      deps.hostsChanged();
    },
    activity: (computerId: string, botId: string) => sandboxes.get(computerId)?.activity(botId),
    hostBlocks: (computerIds: string[]) => computerIds.map((id) => of(id).hostBlocks()).join(""),
    hostBlock: (computerId: string, botId: string, host: string) => of(computerId).hostBlock(botId, host),
    async settleBots(plan: (computerId: string, botId: string) => SandboxPlan, computerIds: string[]): Promise<void> {
      for (const computerId of computerIds) {
        const sandboxesHere = of(computerId);
        for (const botId of sandboxesHere.bots()) {
          const next = plan(computerId, botId);
          if (next !== "keep") await sandboxesHere[next](botId);
        }
      }
    },
    async remove(computerId: string): Promise<void> {
      const gone = of(computerId);
      await gone.removeEverywhere();
      gone.stop();
      sandboxes.delete(computerId);
      rmSync(dirOf(computerId), { recursive: true, force: true });
    },
  };
}
