import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
export function vpsSshConfigText({ controlDir, computers = "", userConfig = join(homedir(), ".ssh", "config"), systemConfig = "/etc/ssh/ssh_config" }: {
  controlDir: string | null; computers?: string; userConfig?: string; systemConfig?: string;
}): string {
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

function configText(sshDir: string, computers: string, platform: NodeJS.Platform): string {
  return platform === "win32"
    ? vpsSshConfigText({ controlDir: null, computers, systemConfig: join(process.env.PROGRAMDATA ?? "C:\\ProgramData", "ssh", "ssh_config") })
    : vpsSshConfigText({ controlDir: controlDirectory(sshDir), computers });
}

function privateSshDir(dataDir: string, platform: NodeJS.Platform): string {
  const sshDir = join(dataDir, VPS_SSH_DIR);
  mkdirSync(sshDir, { recursive: true, mode: 0o700 });
  if (platform !== "win32") chmodSync(sshDir, 0o700);
  return sshDir;
}

export function prepareVpsSsh(dataDir: string, platform: NodeJS.Platform = process.platform): string | null {
  const computersFile = join(dataDir, VPS_SSH_DIR, VPS_COMPUTERS_CONFIG);
  const computers = existsSync(computersFile) ? readFileSync(computersFile, "utf8") : "";
  const sshReadsOnlyPersonsFiles = platform === "win32" && !computers;
  if (sshReadsOnlyPersonsFiles) return null;
  const sshDir = privateSshDir(dataDir, platform);
  const configPath = join(sshDir, "config");
  writeIfChanged(configPath, configText(sshDir, computers, platform), 0o600);
  return configPath;
}

export type SshLogin = { kind: "key"; privateKey: string; block(keyFile: string): string } | { kind: "token"; block(): string };

export const ONCE_PREFIX = "once-";
let sshLogins: ((host: string) => Promise<SshLogin | null>) | null = null;

export function serveSshLogins(next: (host: string) => Promise<SshLogin | null>): void {
  sshLogins = next;
}

export function sshHostOf(dockerArgs: string[]): string | null {
  const [flag, host] = dockerArgs;
  return flag === "-H" && host?.startsWith("ssh://") ? host.slice("ssh://".length) : null;
}

export async function sshForConnection(dataDir: string, host: string | null, platform: NodeJS.Platform = process.platform): Promise<{ config: string | null; removeLogin(): void }> {
  const login = host && sshLogins ? await sshLogins(host) : null;
  if (!login) return { config: prepareVpsSsh(dataDir, platform), removeLogin: () => {} };
  const dir = mkdtempSync(join(privateSshDir(dataDir, platform), ONCE_PREFIX));
  const removeLogin = () => rmSync(dir, { recursive: true, force: true });
  try {
    const keyFile = join(dir, "key");
    if (login.kind === "key") writeFileSync(keyFile, login.privateKey, { mode: 0o600 });
    const config = join(dir, "config");
    writeFileSync(config, configText(join(dataDir, VPS_SSH_DIR), login.block(keyFile), platform), { mode: 0o600 });
    return { config, removeLogin };
  } catch (error) {
    removeLogin();
    throw error;
  }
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
