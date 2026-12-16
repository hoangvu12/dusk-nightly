import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const VPS_SSH_DIR = "ssh";
export const VPS_COMPUTERS_CONFIG = "computers.conf";

export function sshConfigPath(path: string, platform: NodeJS.Platform = process.platform): string {
  return JSON.stringify(platform === "win32" ? path.replace(/\\/g, "/") : path);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** macOS caps Unix socket paths at 104 bytes and OpenSSH appends a temporary suffix, so a long data path cannot host the socket. */
function controlDirectory(sshDir: string): string {
  if (Buffer.byteLength(join(sshDir, `cm-${"0".repeat(40)}`)) <= 80) return sshDir;
  const uid = process.getuid!();
  const id = createHash("sha256").update(resolve(sshDir)).digest("hex").slice(0, 12);
  // /tmp, not tmpdir(): macOS TMPDIR is often too long for a control socket. Validated first so a symlink or another user's dir cannot redirect it.
  const dir = `/tmp/dusk-ssh-${uid}-${id}`;
  try { mkdirSync(dir, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== uid) throw new Error("The VPS SSH control directory is not private to this user");
  chmodSync(dir, 0o700);
  return dir;
}

function writeIfChanged(path: string, content: string, mode: number): void {
  try { if (readFileSync(path, "utf8") === content) { chmodSync(path, mode); return; } } catch {}
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, content, { mode });
  renameSync(temp, path);
}

/** ssh keeps the first value it sees, so the computers added in Settings go first, then the person's file; -F skips the
 * system file, so it goes last. Windows OpenSSH has no ControlMaster, so there `controlDir` is null. */
export function vpsSshConfigText(controlDir: string | null, userConfig = join(homedir(), ".ssh", "config"), systemConfig = "/etc/ssh/ssh_config", computers = ""): string {
  return [
    "# Written by dusk bot for its VPS computer connections. Do not edit;",
    "# it is regenerated. Your own ~/.ssh/config is included after the computers added in Settings.",
    ...(computers ? [computers.trimEnd(), "Host *"] : []),
    ...(existsSync(userConfig) ? [`Include ${sshConfigPath(userConfig)}`] : []),
    "Host *",
    ...(controlDir ? [
      "  ControlMaster auto",
      `  ControlPath ${JSON.stringify(join(controlDir.replace(/%/g, "%%"), "cm-%C"))}`,
      "  ControlPersist 10m",
    ] : []),
    "  ServerAliveInterval 15",
    "  ServerAliveCountMax 3",
    "  ConnectTimeout 10",
    ...(existsSync(systemConfig) ? [`Include ${sshConfigPath(systemConfig)}`] : []),
    "",
  ].join("\n");
}

export function prepareVpsSsh(dataDir: string, platform: NodeJS.Platform = process.platform): string | null {
  const sshDir = join(dataDir, VPS_SSH_DIR);
  const computersFile = join(sshDir, VPS_COMPUTERS_CONFIG);
  const computers = existsSync(computersFile) ? readFileSync(computersFile, "utf8") : "";
  const sshReadsOnlyPersonsFiles = platform === "win32" && !computers;
  if (sshReadsOnlyPersonsFiles) return null;
  mkdirSync(sshDir, { recursive: true, mode: 0o700 });
  if (platform !== "win32") chmodSync(sshDir, 0o700);
  const configPath = join(sshDir, "config");
  const text = platform === "win32"
    ? vpsSshConfigText(null, undefined, join(process.env.PROGRAMDATA ?? "C:\\ProgramData", "ssh", "ssh_config"), computers)
    : vpsSshConfigText(controlDirectory(sshDir), undefined, undefined, computers);
  writeIfChanged(configPath, text, 0o600);
  return configPath;
}

/** ssh joins the remote command into one string for the box's login shell, so every word is quoted for POSIX sh. */
export function vpsDockerCommand(args: string[], configPath: string | null): { command: string; args: string[] } {
  const [flag, host, ...rest] = args;
  if (flag !== "-H" || !host?.startsWith("ssh://")) return { command: "docker", args };
  return {
    command: "ssh",
    args: [...(configPath ? ["-F", configPath] : []), "-T", "-o", "BatchMode=yes", "--", host.slice("ssh://".length), ["docker", ...rest].map(shellQuote).join(" ")],
  };
}
