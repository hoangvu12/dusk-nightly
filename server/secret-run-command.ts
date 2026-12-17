import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeFileAtomicIfChanged } from "./atomic.ts";
import { SPAWNED_PROXIES } from "./proxy-paths.ts";

export const SECRET_RUN_COMMAND = "dusk-secret";

export function installSecretRunCommand(dir: string, platform: NodeJS.Platform = process.platform): void {
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  const asNode = process.versions.electron ? "ELECTRON_RUN_AS_NODE=1 " : "";
  if (platform === "win32") {
    writeFileSync(join(dir, `${SECRET_RUN_COMMAND}.cmd`), `@echo off\r\nsetlocal\r\n${asNode ? "set ELECTRON_RUN_AS_NODE=1\r\n" : ""}"${process.execPath}" "${SPAWNED_PROXIES.secretRun}" %*\r\n`);
    return;
  }
  const quoted = (path: string) => `'${path.replace(/'/g, "'\\''")}'`;
  writeFileSync(join(dir, SECRET_RUN_COMMAND), `#!/bin/sh\n${asNode}exec ${quoted(process.execPath)} ${quoted(SPAWNED_PROXIES.secretRun)} "$@"\n`, { mode: 0o755 });
}

export function secretRunTokenFile(dataDir: string, botId: string, threadId: string): string {
  const digest = createHash("sha256").update(`${botId}\0${threadId}`).digest("hex").slice(0, 24);
  return join(dataDir, "placeholder-tokens", digest, "token");
}

export function writeSecretRunToken(file: string, token: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomicIfChanged(file, token, { mode: 0o600, durable: false });
}

export function secretRunEnv(run: { url: string; tokenFile: string } | undefined): Record<string, string> {
  return run ? { DUSK_PLACEHOLDER_URL: run.url, DUSK_PLACEHOLDER_FILE: run.tokenFile } : {};
}

export const secretRunFolders = (run: { tokenFile: string; commandDir: string } | undefined): string[] => (run ? [dirname(run.tokenFile), run.commandDir] : []);
