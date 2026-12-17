import { join } from "node:path";

import { registerPathDir } from "../env-path.ts";
import { installSecretRunCommand, secretRunTokenFile, writeSecretRunToken } from "../secret-run-command.ts";

export type ShellCapabilityKind = "hooks" | "secrets";

export function createEngineShellIntegrations(deps: {
  port: number;
  dataDir: string;
  mint(botId: string, threadId: string, generation: string, kind: ShellCapabilityKind): string;
}) {
  const url = `http://127.0.0.1:${deps.port}`;
  const commandDir = join(deps.dataDir, "secret-run-bin");
  installSecretRunCommand(commandDir);
  registerPathDir(commandDir);
  return {
    hooks: (botId: string, threadId: string, generation: string): { url: string; token: string } => ({ url, token: deps.mint(botId, threadId, generation, "hooks") }),
    secretRun(botId: string, threadId: string, generation: string): { url: string; tokenFile: string; commandDir: string } {
      const tokenFile = secretRunTokenFile(deps.dataDir, botId, threadId);
      writeSecretRunToken(tokenFile, deps.mint(botId, threadId, generation, "secrets"));
      return { url, tokenFile, commandDir };
    },
  };
}
