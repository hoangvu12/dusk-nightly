import { randomUUID } from "node:crypto";
import { z } from "zod";

import { CLOUD_SWATCHES } from "../shared/billing-api.ts";
import { DESKTOP_COMMAND, DESKTOP_COMMAND_RESULT, DESKTOP_COMMANDS_OFFER, DESKTOP_COMMANDS_WANTED } from "../electron/desktop-commands.mjs";
import { PASS, type RouteHandler } from "./routes/table.ts";

export interface DesktopAppCommand {
  method: "PUT" | "POST";
  path: `/api/desktop-app/${string}`;
  fields: Record<string, z.ZodType>;
}

const PREFIX = "/api/desktop-app/";
const ANSWER_WITHIN_MS = 120_000;

export const DESKTOP_APP_COMMANDS = {
  openAtLogin: { method: "PUT", path: "/api/desktop-app/open-at-login", fields: { on: z.boolean() } },
  appMenuEntry: { method: "PUT", path: "/api/desktop-app/app-menu-entry", fields: { on: z.boolean() } },
  islandAndDock: {
    method: "PUT", path: "/api/desktop-app/island-and-dock",
    fields: { island: z.boolean().optional(), dock: z.boolean().optional(), size: z.enum(["small", "medium", "large"]).optional(), display: z.enum(["active", "built-in", "main"]).optional() },
  },
  talkShortcut: { method: "PUT", path: "/api/desktop-app/talk-shortcut", fields: { enabled: z.boolean().optional(), key: z.enum(["ctrl-opt-space", "ctrl-shift-space", "opt-shift-space"]).optional() } },
  keepAwake: { method: "PUT", path: "/api/desktop-app/keep-awake", fields: { keepAwake: z.boolean().optional(), pluggedIn: z.boolean().optional() } },
  appUpdateDownload: { method: "POST", path: "/api/desktop-app/app-update/download", fields: {} },
  appUpdateRestart: { method: "POST", path: "/api/desktop-app/app-update/restart", fields: {} },
  firewallCheck: { method: "POST", path: "/api/desktop-app/firewall/check", fields: {} },
  firewallFix: { method: "POST", path: "/api/desktop-app/firewall/fix", fields: {} },
  sharedFilesOutputs: { method: "PUT", path: "/api/desktop-app/shared-files/outputs", fields: { enabled: z.boolean() } },
  sharedFilesDeletes: { method: "POST", path: "/api/desktop-app/shared-files/deletes", fields: { folderId: z.string().regex(/^[\w-]{1,200}$/), remove: z.boolean() } },
  workspaceOpen: { method: "POST", path: "/api/desktop-app/workspaces/open", fields: { id: z.string().min(1).max(200) } },
  workspaceRemove: { method: "POST", path: "/api/desktop-app/workspaces/remove", fields: { id: z.string().min(1).max(200) } },
  workspaceColor: { method: "PUT", path: "/api/desktop-app/workspaces/color", fields: { swatch: z.enum(CLOUD_SWATCHES).nullable() } },
  localControl: { method: "PUT", path: "/api/desktop-app/local-control", fields: { on: z.boolean() } },
  cloudMac: {
    method: "PUT", path: "/api/desktop-app/cloud-mac",
    fields: { enabled: z.boolean().optional(), mode: z.enum(["auto", "ask", "never"]).optional(), limitFolders: z.boolean().optional(), screen: z.boolean().optional() },
  },
} as const satisfies Record<string, DesktopAppCommand>;

export interface ParentPort {
  on(event: "message", listener: (event: { data?: unknown }) => void): void;
  postMessage(message: object): void;
}

type Reply = { ok: true; state: unknown } | { ok: false; error: string };

export function createDesktopApp(deps: { port: ParentPort | undefined; deviceName: () => string }) {
  let offered: ReadonlySet<string> | null = null;
  const waiting = new Map<string, (reply: Reply) => void>();
  const commands: readonly DesktopAppCommand[] = Object.values(DESKTOP_APP_COMMANDS);
  const notRunning = () => `the app on ${deps.deviceName()} isn't running`;

  function ask(command: string, input: unknown): Promise<Reply | null> {
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => { waiting.delete(requestId); resolve(null); }, ANSWER_WITHIN_MS);
      waiting.set(requestId, (reply) => { clearTimeout(timer); waiting.delete(requestId); resolve(reply); });
      try {
        deps.port!.postMessage({ type: DESKTOP_COMMAND, requestId, command, input });
      } catch {
        waiting.get(requestId)!({ ok: false, error: notRunning() });
      }
    });
  }

  const routes: RouteHandler = async ({ req, res, path, method, json, readBody }) => {
    const command = commands.find((one) => one.path === path && one.method === method);
    if (!command) return PASS;
    const name = path.slice(PREFIX.length);
    if (!offered) return json(res, 503, { error: notRunning() });
    if (!offered.has(name)) return json(res, 409, { error: `the app on ${deps.deviceName()} doesn't have this setting` });
    const input = z.strictObject(command.fields).safeParse(await readBody(req));
    if (!input.success) return json(res, 400, { error: z.prettifyError(input.error) });
    const reply = await ask(name, input.data);
    if (!reply) return json(res, 504, { error: `the app on ${deps.deviceName()} didn't answer` });
    return reply.ok ? json(res, 200, { state: reply.state }) : json(res, 409, { error: reply.error });
  };

  function receive(raw: unknown) {
    const message = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
    if (message?.type === DESKTOP_COMMANDS_OFFER) {
      offered = new Set(Array.isArray(message.commands) ? message.commands.filter((name): name is string => typeof name === "string") : []);
    } else if (message?.type === DESKTOP_COMMAND_RESULT && typeof message.requestId === "string") {
      waiting.get(message.requestId)?.(message.ok === true ? { ok: true, state: message.state ?? null } : { ok: false, error: typeof message.error === "string" ? message.error : "the app could not change it" });
    }
  }

  deps.port?.on("message", (event) => receive(event.data));
  deps.port?.postMessage({ type: DESKTOP_COMMANDS_WANTED });

  return { routes };
}
