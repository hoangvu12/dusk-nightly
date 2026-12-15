import { z } from "zod";

import type { RunCommandAnswer } from "../device-command-ask.ts";
import { runCommandRoute } from "../device-commands.ts";
import type { DeviceLink } from "../device-link/link.ts";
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

export function createRunCommandRoutes(deps: {
  link: Pick<DeviceLink, "devices" | "call">;
  asksFirst(): boolean;
  ask(request: { device: string; command: string }, ended: AbortSignal): Promise<RunCommandAnswer>;
}): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (method !== "POST" || path !== "/api/internal/run-command") return PASS;
    const parsed = body.safeParse(await readBody(req));
    if (!parsed.success) return json(res, 400, { error: z.prettifyError(parsed.error) });
    const { device: wanted, command, timeout_seconds: seconds } = parsed.data;
    const devices = deps.link.devices();
    const device = devices.find((one) => one.id === wanted) ?? devices.find((one) => one.name.toLowerCase() === wanted.toLowerCase());
    if (!device) return json(res, 404, { error: `There is no device called ${wanted}. Your devices: ${devices.map((one) => one.name).join(", ")}.` });
    if (!device.online) return json(res, 409, { error: `${device.name} is offline, so the command did not run there.` });
    if (deps.asksFirst()) {
      const ended = new AbortController();
      res.once("close", () => ended.abort());
      if (await deps.ask({ device: device.name, command }, ended.signal) === "deny") {
        return json(res, 403, { error: `The person did not allow running this on ${device.name}, so it did not run.` });
      }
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
