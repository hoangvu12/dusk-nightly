import { rmSync } from "node:fs";
import { join } from "node:path";

import { E2B_COMPUTER_ALIAS_PREFIX } from "../../shared/computers.ts";
import { createE2bSandboxes, type E2bSandboxes } from "../e2b-sandboxes.ts";
import { e2bBotHost, type E2bHosts } from "../e2b-hosts.ts";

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

  const hosts: E2bHosts = {
    async wake(computerId, botId) {
      await of(computerId).wake(botId);
      deps.hostsChanged();
    },
    activity: (computerId, botId) => sandboxes.get(computerId)?.activity(botId),
  };

  return {
    hosts,
    hostBlocks: (computerIds: string[]) => computerIds.map((id) => of(id).hostBlocks()).join(""),
    async remove(computerId: string): Promise<void> {
      const gone = of(computerId);
      await gone.removeEverywhere();
      gone.stop();
      sandboxes.delete(computerId);
      rmSync(dirOf(computerId), { recursive: true, force: true });
    },
  };
}
