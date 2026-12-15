import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { removeTempDir } from "./testing/cleanup.ts";
import { runCommandRoute, serveDeviceCommands } from "./device-commands.ts";

type Served = (input: { command: string; timeoutSeconds: number }) => Promise<unknown>;

const windows = process.platform === "win32";
let scratch: string;
let run: Served;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "dusk-device-commands-"));
  serveDeviceCommands({
    handle: (route, handler) => {
      expect(route.name).toBe(runCommandRoute.name);
      run = (input) => handler(route.input.parse(input), { id: "caller", address: "127.0.0.1" }).then((output) => runCommandRoute.output.parse(output));
    },
  });
});

afterAll(() => removeTempDir(scratch));

describe(`run_command on this Device (${windows ? "PowerShell" : "the login shell"})`, () => {
  it("returns the command's output and exit code", async () => {
    const command = windows ? "Write-Output $PSVersionTable.PSEdition; [Console]::Error.WriteLine('warned'); exit 3" : "echo $0; echo warned >&2; exit 3";
    const ran = await run({ command, timeoutSeconds: 30 }) as { exitCode: number; stdout: string; stderr: string; timedOut: boolean };
    expect(ran).toMatchObject({ exitCode: 3, timedOut: false });
    if (windows) expect(ran.stdout.trim()).toMatch(/^(Desktop|Core)$/);
    else expect(ran.stdout.trim()).toBe(userInfo().shell || "/bin/sh");
    expect(ran.stderr.trim()).toBe("warned");
  });

  it("stops a command over its timeout together with what it started, and says it timed out", async () => {
    const pidFile = join(scratch, "child.pid");
    const command = windows
      ? `$child = Start-Process -PassThru -WindowStyle Hidden -FilePath powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep 300'; Set-Content -LiteralPath '${pidFile}' $child.Id; Start-Sleep 300`
      : `sleep 300 & echo $! > '${pidFile}'; wait`;
    const started = Date.now();
    const ran = await run({ command, timeoutSeconds: 3 }) as { timedOut: boolean };
    expect(ran.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(30_000);
    const child = Number(readFileSync(pidFile, "utf8").trim());
    await expect.poll(() => alive(child), { timeout: 10_000 }).toBe(false);
  }, 60_000);
});
