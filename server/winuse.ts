import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

import { WINUSE_INSTALL } from "../shared/winuse.ts";
import type { ComputerWant } from "./surface.ts";

/** winuse's installer puts it in %LOCALAPPDATA%\winuse and adds that folder to the user PATH, which a server started
 * before the install does not see. */
export function winuseExe(env: NodeJS.ProcessEnv = process.env): string | null {
  const folders = [...(env.PATH ?? env.Path ?? "").split(delimiter), env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "winuse") : ""];
  return folders.filter(Boolean).map((folder) => join(folder, "winuse.exe")).find((exe) => existsSync(exe)) ?? null;
}

export function offersThisComputer(driverGranted: boolean): boolean {
  return process.platform !== "linux" || driverGranted;
}

export function winuseRunsThisComputer(input: { cloudHome: boolean; driverGranted: boolean }): boolean {
  return process.platform === "win32" && !input.cloudHome && !input.driverGranted;
}

export function winuseHere(input: { computer: ComputerWant; ownCloud: boolean; engineShell: boolean; cloudHome: boolean; driverGranted: boolean }): boolean {
  const auto = input.computer === undefined;
  return winuseRunsThisComputer(input) && input.engineShell && (input.computer === "local" || (auto && !input.ownCloud));
}

export function winuseNote(exe: string | null): string {
  if (!exe) {
    return ` Screen work on this PC goes through winuse, and winuse is not installed here. When a task needs this PC's screen or browser, say in one short sentence that winuse is not installed, and give the person the PowerShell command that installs it: \`${WINUSE_INSTALL}\`. Install it yourself only when they agree, then follow the winuse skill. Meanwhile finish what you can without the screen.`;
  }
  return ` Screen work on this PC, its apps and the person's own browser with their logins, goes through winuse at ${exe}, run with your own shell. Follow the winuse skill.`;
}
