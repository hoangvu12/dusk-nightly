import { z } from "zod";

import { RUN_COMMAND_TOOL } from "../../shared/ask-first.ts";
import type { AskFirstOutcome, AskFirstRequest } from "../ask-first.ts";
import { runCommandRoute } from "../device-commands.ts";
import type { WireDevice } from "../../shared/device-link.ts";
import { lastSeen } from "../../shared/device-link.ts";
import { onlineDevice, whyNotOnline, type DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError } from "../device-link/route.ts";
import { RUN_COMMAND_DEFAULT_SECONDS, RUN_COMMAND_MAX_SECONDS } from "../drivers/agents-device-tools.ts";
import { PASS, type RouteHandler } from "./table.ts";

const LINK_GRACE_MS = 15_000;

const body = z.object({
  device: z.string().trim().min(1),
  command: z.string().min(1),
  timeout_seconds: z.number().int().min(1).max(RUN_COMMAND_MAX_SECONDS).default(RUN_COMMAND_DEFAULT_SECONDS),
});

type Ran = z.output<typeof runCommandRoute.output>;

function resultText(device: string, seconds: number, ran: Ran): { text: string; isError?: true } {
  const lines = [ran.timedOut
    ? `Stopped on ${device}: the command ran past its ${seconds}-second limit, so it and everything it started were stopped.`
    : `Ran on ${device}: exit code ${ran.exitCode ?? "unknown"}`];
  if (ran.stdout) lines.push("--- stdout ---", ran.stdout.replace(/\s+$/, ""));
  if (ran.stderr) lines.push("--- stderr ---", ran.stderr.replace(/\s+$/, ""));
  if (!ran.stdout && !ran.stderr && !ran.timedOut) lines.push("(no output)");
  return { text: lines.join("\n"), ...(ran.exitCode !== 0 || ran.timedOut ? { isError: true as const } : {}) };
}

const PLATFORM_NAMES: Record<string, string> = { darwin: "macOS", win32: "Windows", linux: "Linux" };

export function devicesText(devices: readonly WireDevice[], home: string | null): string {
  return devices.map((device) => {
    const marks = [device.platform && (PLATFORM_NAMES[device.platform] ?? device.platform), device.id === home && "Home", device.alwaysOn && "always on"].filter(Boolean);
    const offline = device.lastSeenAt ? `offline (${lastSeen(device.lastSeenAt)})` : "offline";
    const state = device.self ? "online, the Device you run on" : device.online ? "online"
      : device.unreachablePort === undefined ? offline : `unreachable: ${whyNotOnline(device)}`;
    return `- ${device.name}${marks.length ? ` (${marks.join(", ")})` : ""}: ${state}`;
  }).join("\n");
}

export function createDeviceToolRoutes(deps: {
  link: Pick<DeviceLink, "devices" | "call">;
  home(): string | null;
  ask(request: AskFirstRequest): Promise<AskFirstOutcome>;
}): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (method === "GET" && path === "/api/internal/devices") return json(res, 200, { text: devicesText(deps.link.devices(), deps.home()) });
    if (method !== "POST" || path !== "/api/internal/run-command") return PASS;
    const parsed = body.safeParse(await readBody(req));
    if (!parsed.success) return json(res, 400, { error: z.prettifyError(parsed.error) });
    const { device: wanted, command, timeout_seconds: seconds } = parsed.data;
    const device = onlineDevice(deps.link, wanted);
    if (device instanceof DeviceLinkError) return json(res, device.status, { error: device.message });
    if (await deps.ask({ tool: RUN_COMMAND_TOOL, subject: device.name, change: command }) === "deny") {
      return json(res, 403, { error: `The person did not allow running this on ${device.name}, so it did not run.` });
    }
    try {
      const ran = await deps.link.call(device.id, runCommandRoute, { command, timeoutSeconds: seconds }, { timeoutMs: seconds * 1000 + LINK_GRACE_MS });
      return json(res, 200, resultText(device.name, seconds, ran));
    } catch (error) {
      if (!(error instanceof DeviceLinkError)) throw error;
      return json(res, 502, { error: error.status === 504 ? `${device.name} did not answer, so whether the command ran is unknown.` : error.message });
    }
  };
}
