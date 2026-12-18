import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareVpsSsh as prepare, sshConfigPath, VPS_COMPUTERS_CONFIG, vpsDockerCommand, vpsSshConfigText } from "./vps-ssh.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), "dusk-vps-ssh-")); dirs.push(dir); return dir; };
function prepareVpsSsh(...args: Parameters<typeof prepare>) {
  const result = prepare(...args);
  const controlPath = result && readFileSync(result, "utf8").match(/^  ControlPath (.+)$/m)?.[1];
  if (controlPath) {
    const dir = dirname(JSON.parse(controlPath));
    if (dir.startsWith("/tmp/dusk-ssh-") && !dirs.includes(dir)) dirs.push(dir);
  }
  return result;
}

describe("VPS SSH connection sharing supplied by the app", () => {
  it("does nothing on Windows, where OpenSSH has no connection sharing", () => {
    const data = scratch();
    expect(prepareVpsSsh(data, "win32")).toBeNull();
    expect(existsSync(join(data, "ssh"))).toBe(false);
  });

  const realSsh = [process.platform === "win32" ? "C:\\Windows\\System32\\OpenSSH\\ssh.exe" : "/usr/bin/ssh"].find((path) => existsSync(path));
  it.skipIf(!realSsh)("reaches a computer added in Settings by its alias", () => {
    const data = scratch();
    const key = join(data, "ssh", "keys", "abc");
    mkdirSync(dirname(key), { recursive: true });
    writeFileSync(key, "");
    writeFileSync(join(data, "ssh", VPS_COMPUTERS_CONFIG), `Host dusk-computer-abc
  HostName 192.0.2.7
  User ubuntu
  Port 2222
  IdentityFile ${sshConfigPath(key)}
`);
    const configPath = prepareVpsSsh(data)!;
    const parsed = spawnSync(realSsh!, ["-G", "-F", configPath, "dusk-computer-abc"], { encoding: "utf8" });
    expect(parsed.status, parsed.stderr).toBe(0);
    expect(parsed.stdout).toContain("hostname 192.0.2.7");
    expect(parsed.stdout).toContain("user ubuntu");
    expect(parsed.stdout).toContain("port 2222");
    expect(parsed.stdout.toLowerCase()).toContain(`identityfile ${key.replace(/\\/g, "/").toLowerCase()}`);
  });
});

// The sharing is POSIX (control paths, PATH, file modes); Windows never installs it.
describe.skipIf(process.platform === "win32")("VPS SSH connection sharing on POSIX", () => {
  it("writes a config that includes the person's own file first and fills in sharing and timeouts", () => {
    const home = scratch();
    const userConfig = join(home, "config"); writeFileSync(userConfig, "Host my-vps\n  ControlMaster no\n");
    const text = vpsSshConfigText({ controlDir: "/data/ssh", userConfig, systemConfig: join(home, "missing-system-config") });
    const lines = text.split("\n");
    expect(lines.findIndex((line) => line === `Include ${JSON.stringify(userConfig)}`)).toBeLessThan(lines.indexOf("Host *"));
    expect(text).toContain("  ControlMaster auto");
    expect(text).toContain('  ControlPath "/data/ssh/cm-%C"');
    expect(text).toContain("  ControlPersist 10m");
    expect(text).toContain("  ServerAliveInterval 15");
    expect(text).toContain("  ConnectTimeout 10");
    expect(text).not.toContain("missing-system-config");
    expect(vpsSshConfigText({ controlDir: "/data/ssh", userConfig: join(home, "absent"), systemConfig: join(home, "absent2") })).not.toContain("Include");
  });

  it("writes that config with private modes and returns its path", () => {
    const data = scratch();
    const configPath = prepareVpsSsh(data, "linux");
    expect(configPath).toBe(join(data, "ssh", "config"));
    expect(statSync(configPath!).mode & 0o777).toBe(0o600);
    expect(statSync(join(data, "ssh")).mode & 0o777).toBe(0o700);
    expect(prepareVpsSsh(data, "linux")).toBe(configPath);
  });

  it.skipIf(!existsSync("/usr/bin/ssh"))("quotes spaces in user config and socket paths for OpenSSH", () => {
    const home = scratch();
    const userConfig = join(home, "my config");
    writeFileSync(userConfig, "Host fixture-vps\n  HostName 192.0.2.1\n");
    const config = vpsSshConfigText({ controlDir: "/isolated/space path/100%", userConfig, systemConfig: join(home, "absent") });
    // A real file, not /dev/stdin: spawnSync feeds stdin through a socketpair, which Linux refuses to reopen (ENXIO).
    const generatedConfig = join(home, "generated config");
    writeFileSync(generatedConfig, config);
    const parsed = spawnSync("/usr/bin/ssh", ["-G", "-F", generatedConfig, "fixture-vps"], { encoding: "utf8" });
    expect(parsed.status, parsed.stderr).toBe(0);
    expect(parsed.stdout).toContain("hostname 192.0.2.1\n");
    expect(parsed.stdout).toContain("controlpath /isolated/space path/100%/cm-");
  });

  it("uses a stable private short socket path for a long data directory", () => {
    const data = join(scratch(), "long-data-path-".repeat(10));
    const setup = prepareVpsSsh(data, "darwin");
    const controlPath = JSON.parse(readFileSync(setup!, "utf8").match(/^  ControlPath (.+)$/m)![1]!);
    expect(Buffer.byteLength(controlPath.replace("%C", "0".repeat(40)))).toBeLessThanOrEqual(80);
    expect(statSync(dirname(controlPath)).mode & 0o777).toBe(0o700);
    expect(statSync(dirname(controlPath)).uid).toBe(process.getuid!());
    expect(prepareVpsSsh(data, "darwin")).toBe(setup);
  });

  it("does not follow a pre-existing symlink for the short control directory", () => {
    const data = join(scratch(), "long-data-path-".repeat(10));
    const id = createHash("sha256").update(resolve(data, "ssh")).digest("hex").slice(0, 12);
    const controlDir = `/tmp/dusk-ssh-${process.getuid!()}-${id}`;
    dirs.push(controlDir);
    const target = scratch();
    symlinkSync(target, controlDir);
    expect(() => prepare(data, "linux")).toThrow("not private");
  });
});

describe.skipIf(process.platform === "win32")("Docker commands for an SSH box", () => {
  it("leaves this server's own docker calls to the local docker", () => {
    expect(vpsDockerCommand(["ps", "-a"], "/data/ssh/config")).toEqual({ command: "docker", args: ["ps", "-a"] });
  });

  it("runs the box's docker over plain ssh, with every word reaching it unchanged", () => {
    const bin = scratch();
    writeFileSync(join(bin, "ssh"), '#!/bin/sh\nfor last; do :; done\nexec sh -c "$last"\n', { mode: 0o700 });
    writeFileSync(join(bin, "docker"), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
    const words = ["exec", "-e", "A=it's $HOME `x`", "box", "python3", "-c", "print(\"a\")\nprint('b')"];
    const { command, args } = vpsDockerCommand(["-H", "ssh://my-box", ...words], "/data/ssh/config");
    expect(args.slice(0, 6)).toEqual(["-F", "/data/ssh/config", "-T", "-o", "BatchMode=yes", "--"]);
    expect(args[6]).toBe("my-box");
    const result = spawnSync(join(bin, command), args, { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin` } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(`${words.join("\n")}\n`);
  });
});
