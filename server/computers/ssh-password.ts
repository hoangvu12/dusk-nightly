import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { augmentedPath } from "../env-path.ts";

const execFileAsync = promisify(execFile);

export interface PasswordBox { host: string; user: string; port?: number }

const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

/** ssh reads a password only from a terminal or from the SSH_ASKPASS program, which it runs with ssh's own environment. */
function askpassProgram(dir: string): string {
  const windows = process.platform === "win32";
  const path = join(dir, windows ? "askpass.cmd" : "askpass.sh");
  writeFileSync(path, windows
    ? `@set ELECTRON_RUN_AS_NODE=1\r\n@"${process.execPath}" -p process.env.DUSK_SSH_PASSWORD\r\n`
    : `#!/bin/sh\nprintf '%s\\n' "$DUSK_SSH_PASSWORD"\n`, { mode: 0o700 });
  return path;
}

export async function installKeyWithPassword(box: PasswordBox, password: string, hostKeys: { alias: string; knownHosts: string }): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "dusk-ssh-login-"));
  try {
    const keyPath = join(dir, "key");
    const env = { ...process.env, PATH: augmentedPath() };
    await execFileAsync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "dusk-computer", "-f", keyPath], { timeout: 30_000, env });
    const publicKey = readFileSync(`${keyPath}.pub`, "utf8").trim();
    const install = `umask 077; mkdir -p ~/.ssh && printf '%s\\n' ${quote(publicKey)} >> ~/.ssh/authorized_keys`;
    try {
      await execFileAsync("ssh", [
        "-T", ...(box.port ? ["-p", String(box.port)] : []),
        "-o", "BatchMode=no", "-o", "PubkeyAuthentication=no", "-o", "PreferredAuthentications=password,keyboard-interactive",
        "-o", "NumberOfPasswordPrompts=1", "-o", "ConnectTimeout=15",
        "-o", `HostKeyAlias=${hostKeys.alias}`, "-o", `UserKnownHostsFile=${hostKeys.knownHosts}`, "-o", "StrictHostKeyChecking=accept-new",
        "--", `${box.user}@${box.host}`, install,
      ], {
        timeout: 45_000,
        windowsHide: true,
        env: { ...env, SSH_ASKPASS: askpassProgram(dir), SSH_ASKPASS_REQUIRE: "force", DISPLAY: process.env.DISPLAY || "dusk", DUSK_SSH_PASSWORD: password },
      });
    } catch (error) {
      const said = String((error as { stderr?: string }).stderr ?? "").trim().split("\n").filter(Boolean).at(-1) ?? (error as Error).message;
      throw new Error(/permission denied/i.test(said) ? "The box refused that user name and password." : `Couldn't sign in to the box: ${said}`);
    }
    return readFileSync(keyPath, "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
