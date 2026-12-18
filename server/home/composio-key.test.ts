import { mkdtempSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AppConfig } from "../config.ts";
import { shareComposioKey } from "./composio-key.ts";
import { SYNC_MS } from "./home.ts";

type Deps = Parameters<typeof shareComposioKey>[0];

function homeVaultWith(key: string | null) {
  let saved = key === null ? null : { id: "s1", value: key };
  const vault = {
    secretFind: async () => saved,
    secretAdopt: async ({ value }: { value: string }) => { saved = { id: "s2", value }; return saved; },
    secretRemove: async () => { saved = null; return true; },
  };
  return { vault: vault as unknown as Deps["vault"], held: () => saved?.value ?? null, clear: () => { saved = null; } };
}

function startDevice(dataDir: string, home: ReturnType<typeof homeVaultWith>, keyHere: string) {
  const cfg: AppConfig = { composio: { apiKey: keyHere } };
  const forgetHere = vi.fn();
  shareComposioKey({ vault: home.vault, cfg, dataDir, forgetHere });
  return { cfg, forgetHere };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  delete process.env.COMPOSIO_API_KEY;
});

it("drops a key Home cleared while this Device was off, and tells the desktop to forget its copy", async () => {
  const dataDir = mkdtempSync(join(homedir(), "composio-key-"));
  const home = homeVaultWith("ak_shared");
  startDevice(dataDir, home, "ak_shared");
  await vi.advanceTimersByTimeAsync(SYNC_MS);
  vi.clearAllTimers();

  home.clear();
  const restarted = startDevice(dataDir, home, "ak_shared");
  await vi.advanceTimersByTimeAsync(SYNC_MS * 2);

  expect(home.held()).toBeNull();
  expect(restarted.cfg.composio?.apiKey).toBe("");
  expect(restarted.forgetHere).toHaveBeenCalledTimes(1);
});

it("still shares a key this Device had before Home held one", async () => {
  const dataDir = mkdtempSync(join(homedir(), "composio-key-"));
  const home = homeVaultWith(null);
  const device = startDevice(dataDir, home, "ak_typed_here");
  await vi.advanceTimersByTimeAsync(SYNC_MS * 2);

  expect(home.held()).toBe("ak_typed_here");
  expect(device.forgetHere).not.toHaveBeenCalled();
});
