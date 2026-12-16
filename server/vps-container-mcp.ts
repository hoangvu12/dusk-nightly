// Stdio bridge to the Cua MCP server in a VPS container; auth is the user's SSH config and agent, and nothing is stored here.
import { runMcpBridge } from "./mcp-bridge.ts";
import { vpsContainerMcpArgs, vpsDockerArgs } from "./vps-computer.ts";
import { DATA_DIR } from "./config.ts";
import { augmentedPath, withSystemPath } from "./env-path.ts";
import { prepareVpsSsh, vpsDockerCommand } from "./vps-ssh.ts";
import { sandboxComputerResultLine } from "./sandbox-computer-guidance.ts";
import { createSandboxComputerSession } from "./sandbox-computer-session.ts";
import { createBotPointerReporter } from "./bot-pointer.ts";

const [alias, containerName, screenJson] = process.argv.slice(2);
const sshAlias = alias ?? "";
let args: string[];
try {
  args = vpsContainerMcpArgs(sshAlias, containerName ?? "", screenJson ? JSON.parse(screenJson) : undefined);
} catch {
  process.stderr.write("invalid VPS MCP connection\n");
  process.exit(2);
}

// The driving pair rides in env, not argv: argv is world-readable through `ps`.
const controlUrl = process.env.DUSK_CONTROL_URL ?? "";
const controlToken = process.env.DUSK_CONTROL_TOKEN ?? "";
// spawned with no PATH (an MCP client passing only the config's env), docker would not be found
if (!process.env.PATH) process.env.PATH = withSystemPath(process.env).PATH;
const sshConfig = process.env.DUSK_SSH_CONFIG || prepareVpsSsh(DATA_DIR);
const session = createSandboxComputerSession();

runMcpBridge({
  ...vpsDockerCommand(args, sshConfig),
  env: { ...process.env, PATH: augmentedPath() },
  label: "VPS Cua Driver",
  // Probe the transport, not the driver: a busy desktop mid-tool-call must never look dead.
  liveness: vpsDockerCommand(vpsDockerArgs(sshAlias, ["version", "--format", "{{.Server.Version}}"]), sshConfig),
  rewriteRequest: session.request,
  relay: session.relay,
  rewriteResponse: (line) => session.response(sandboxComputerResultLine(line)),
  ...(controlUrl && controlToken ? { gate: { url: controlUrl, token: controlToken }, observe: createBotPointerReporter({ url: controlUrl, token: controlToken }) } : {}),
});
