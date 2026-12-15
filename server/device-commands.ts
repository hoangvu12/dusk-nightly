import { homedir, userInfo } from "node:os";
import { z } from "zod";

import type { DeviceLink } from "./device-link/link.ts";
import { linkRoute } from "./device-link/route.ts";
import { RUN_COMMAND_MAX_SECONDS } from "./drivers/agents-device-tools.ts";
import { commandEnvironment, runProcess, shellInvocation } from "./host-shell-mcp.ts";

const COMMAND_LIMIT = 20_000;

export const runCommandRoute = linkRoute("run-command",
  z.object({ command: z.string().min(1).max(COMMAND_LIMIT), timeoutSeconds: z.number().int().min(1).max(RUN_COMMAND_MAX_SECONDS) }),
  z.object({ exitCode: z.number().nullable(), stdout: z.string(), stderr: z.string(), timedOut: z.boolean() }));

function terminalShell(command: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv, loginShell: string | null): { file: string; args: string[] } {
  if (platform === "win32") return shellInvocation(command, platform, env);
  return { file: loginShell || "/bin/sh", args: ["-lc", command] };
}

export function serveDeviceCommands(link: Pick<DeviceLink, "handle">): void {
  link.handle(runCommandRoute, async ({ command, timeoutSeconds }) => {
    const env = commandEnvironment(process.env);
    const { file, args } = terminalShell(command, process.platform, env, userInfo().shell);
    const result = await runProcess(file, args, { cwd: homedir(), env, timeoutMs: timeoutSeconds * 1000 });
    return { exitCode: result.code, stdout: result.stdout, stderr: result.stderr, timedOut: result.timedOut };
  });
}
