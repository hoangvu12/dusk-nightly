import type { Action } from "./action.ts";
import { BOTS } from "./bots.ts";
import { CHATS } from "./chats.ts";
import { COMPUTERS } from "./computers.ts";
import { DESKTOP_APP } from "./desktop-app.ts";
import { DEVICES } from "./devices.ts";
import { KEYS } from "./keys.ts";
import { MCP } from "./mcp.ts";
import { PEOPLE } from "./people.ts";

export type { Action, Method, Risk } from "./action.ts";
export { BORDERLINE } from "./borderline.ts";

export const ACTION_CATALOG: readonly Action[] = [...BOTS, ...CHATS, ...COMPUTERS, ...DESKTOP_APP, ...DEVICES, ...KEYS, ...MCP, ...PEOPLE];

const BY_ID = new Map(ACTION_CATALOG.map((action) => [action.id, action]));

export function findAction(id: string): Action | undefined {
  return BY_ID.get(id);
}

export const ACTIONS_WITHOUT_ENTRY: readonly { reason: string; actions: readonly string[] }[] = [
  {
    reason: "Kept by the page itself; the server never sees it",
    actions: [
      "Reorder sidebar sections", "Live viewer controls (pop out, full screen, zoom, reconnect)", "Reload after a server update",
      "Open About", "Show keyboard shortcuts", "Open the help center", "See feedback I've sent", "Sidebar bot order (recent or custom)",
      "Show the feedback button", "Show usage as used or left", "Copy someone's invite link", "Voice input settings",
    ],
  },
  {
    reason: "Done in the desktop app with the person at it: a folder picker, a pairing code, a sign-in, or a file saved or opened there",
    actions: [
      "Add your own server", "Reach the linked server over SSH", "Connect this app to another computer", "Add a workspace",
      "Locate or open a shared folder", "Share a folder with My Cloud", "Move the app to Applications", "Export diagnostics or open the logs folder",
      "Export the usage log for support", "Add, switch or sign out of an account", "Cancel a pending Cloud purchase or sign-in",
      "Open the account dashboard", "Sign in to or out of the dusk cloud account",
    ],
  },
  {
    reason: "A move or backup the desktop app drives step by step between computers",
    actions: [
      "Forget a linked server", "Back up a linked server", "Restore a linked server's backup",
      "Move this computer's bots to My Cloud", "Move a server's bots to My Cloud", "Bring bots back home",
    ],
  },
  {
    reason: "Paid in the browser on a real click; there is no server route to call",
    actions: [
      "Add a cloud desktop", "Get dusk cloud", "Get more space", "Buy dusk cloud", "Upgrade the plan", "Manage plan or billing",
      "Get more pages",
    ],
  },
  {
    reason: "Needs the person at their own device: an OS permission, the microphone, or typing into a live screen",
    actions: [
      "Allow dusk bot to control this Mac's screen", "Start a live voice call", "Device notifications when work finishes",
      "Allow device notifications and pick the sound", "Type text or a code into the live browser", "Sign in to a site in the bot's browser",
    ],
  },
  {
    reason: "Done by a bot tool through its own route; dusk bot calls the tool",
    actions: [
      "Move bots onto a newly connected key", "Sign in to a site with a saved login", "Ask the person for a secret",
      "Ask the person to sign in", "Have the bot buy something", "Show shopping results", "Send a teammate a message",
      "Tell bots what to ping you about", "Make an artifact", "Change an artifact", "Export an artifact", "Publish a page from a file",
      "Export a document",
    ],
  },
  {
    reason: "The app does it by itself",
    actions: [
      "Lend this computer's connection to My Cloud", "Delete the frozen copy after a move", "Report that the person is active",
      "Tell a Cloud its window is focused",
    ],
  },
  { reason: "Carries sign-in tokens, which never go through a bot", actions: ["Carry this computer's AI sign-ins to dusk cloud"] },
  { reason: "Not one Action: every bot and thread route already reaches the Device the bot lives on", actions: ["Use a bot on another device"] },
  { reason: "Driven by an app's frame inside the chat", actions: ["Use an MCP App inside a chat"] },
  { reason: "Happens on an outside website", actions: ["Invite someone to a Team Cloud", "Share an artifact"] },
  { reason: "No route lists them yet", actions: ["List every published page"] },
];

export const NOT_ACTIONS: readonly ({ route: string; reason: string } | { prefix: string; reason: string })[] = [
  { prefix: "/api/internal/", reason: "a bot tool's own route" },
  { prefix: "/api/vault/contacts", reason: "personal contact details the person keeps in Settings → Vault; a bot reads one field through vault_contact" },
  { prefix: "/api/testing/", reason: "exists only in tests" },
  { prefix: "/api/cloud/", reason: "the Admin's signed calls to a Cloud" },
  { prefix: "/api/cloud-send/", reason: "the desktop app moving a computer to My Cloud" },
  { route: "/api/cloud-move", reason: "the desktop app moving a computer to My Cloud" },
  { prefix: "/api/cloud-move/", reason: "the desktop app moving a computer to My Cloud" },
  { route: "/api/move/forget", reason: "the desktop app cleaning up after a move" },
  { route: "/api/team-move-in", reason: "a bot arriving on a Team Cloud" },
  { prefix: "/api/team-move-in/", reason: "a bot arriving on a Team Cloud" },
  { prefix: "/api/sync/", reason: "the desktop app syncing shared folders" },
  { route: "/api/settings-sync", reason: "the desktop app carrying settings between places" },
  { prefix: "/api/settings-sync/", reason: "the desktop app carrying settings between places" },
  { route: "/api/connector-sync", reason: "sign-ins lent between Devices" },
  { prefix: "/api/connector-sync/", reason: "sign-ins lent between Devices" },
  { route: "/api/phones/self", reason: "the phone app's own jobs" },
  { prefix: "/api/phones/self/", reason: "the phone app's own jobs" },
  { route: "/api/mac/self", reason: "the Mac app's own jobs" },
  { prefix: "/api/mac/self/", reason: "the Mac app's own jobs" },
  { prefix: "/api/mobile/", reason: "the companion app's plumbing" },
  { route: "/api/live/device-revoked", reason: "the companion app's plumbing" },
  { route: "/api/computer/egress/agent", reason: "the link agent" },
  { route: "/api/computer/egress/link", reason: "the desktop app lending its connection" },
  { route: "/api/computer/screen-transport", reason: "a live screen's stream" },
  { prefix: "/api/desktop-viewer/", reason: "a live desktop's stream, opened after computer.join" },
  { route: "/api/events", reason: "the app's event stream" },
  { route: "/api/threads/([\\w-]+)/events", reason: "the app's event stream" },
  { route: "/api/threads/([\\w-]+)/messages/([\\w-]+)/app", reason: "an MCP App's frame inside the chat" },
  { route: "/api/threads/[\\w-]+/messages/[\\w-]+/app", reason: "an MCP App's frame inside the chat" },
  { prefix: "/api/bots/([\\w-]+)/apps/", reason: "an MCP App's frame inside the chat" },
  { prefix: "/api/bots/[\\w-]+/apps/", reason: "an MCP App's frame inside the chat" },
  { route: "/api/bots/([\\w-]+)/ui-input", reason: "the person's own typing on a UI card, saved as they type" },
  { route: "/api/bots/[\\w-]+/ui-input", reason: "the person's own typing on a UI card, saved as they type" },
  { route: "/api/bots/([\\w-]+)/intro", reason: "posted by the app after a bot is made" },
  { route: "/api/bots/([\\w-]+)/import-note", reason: "posted by the app after an import" },
  { route: "/api/bots/[\\w-]+/import-note", reason: "posted by the app after an import" },
  { route: "/api/bots/([\\w-]+)/helper-followup", reason: "posted by the app after a key is added" },
  { route: "/api/bots/[\\w-]+/helper-followup", reason: "posted by the app after a key is added" },
  { route: "/api/bots/[\\w-]+/messages/guarded", reason: "for outside interfaces such as the Slack worker" },
  { route: "/api/boot", reason: "app start" },
  { route: "/api/health", reason: "health check" },
  { route: "/api/version", reason: "app start" },
  { route: "/api/seal-key", reason: "the key a client seals secrets to" },
  { prefix: "/api/auth/", reason: "signing in a browser or app" },
  { route: "/api/pair", reason: "redeeming a pairing code on the new device" },
  { route: "/api/session", reason: "the desktop app's own sign-in" },
  { route: "/api/presence/active", reason: "sent by the app as the person uses it" },
  { route: "/api/link-preview", reason: "fetched when a link is shown" },
  { route: "/api/link-preview(?:/image/[a-f0-9]{32})?", reason: "fetched when a link is shown" },
  { route: "/api/site-icon", reason: "fetched when a site is shown" },
  { route: "/api/stop-line", reason: "a check the app runs before an @everyone send" },
  { route: "/api/voice/clean", reason: "runs while the person dictates" },
  { route: "/api/tts/transcribe", reason: "runs while the person dictates" },
  { route: "/api/voice/local/transcribe", reason: "runs while the person dictates" },
  { route: "/api/live/session", reason: "needs the device's microphone" },
  { route: "/api/updates/busy", reason: "the server's own updater" },
  { route: "/api/updates/compose/host", reason: "the server's own updater" },
  { route: "/api/webhooks/public-origin", reason: "set by the desktop app" },
  { route: "/api/dashboard/experience", reason: "sent by the app on its own" },
  { route: "/api/dashboard/usage-notes", reason: "sent by the app on its own" },
  { route: "/api/instances/refresh-models", reason: "sent by the app on its own when a model picker opens or it comes back" },
  { route: "/api/artifacts/link", reason: "the desktop app linking a self-hosted server to its owner's account" },
  { route: "/api/team-map", reason: "no screen calls it" },
  { route: "/api/app-tokens/callback", reason: "an OAuth callback" },
  { route: "/api/app-tokens", reason: "a prefix check; its routes are entries" },
  { prefix: "/api/logins/1password/", reason: "a prefix check; its routes are entries" },
  { prefix: "/api/team/my-connections/", reason: "a prefix check; its routes are entries" },
  { route: "/api/slack", reason: "a prefix check; its routes are entries" },
  { prefix: "/api/page-files/", reason: "serves a published page's files" },
  { route: "/api/threads/<id>", reason: "text in a message, not a route" },
  { prefix: "/api/v1/", reason: "a model provider's API, called by the server" },
  { route: "/api/bug-reports", reason: "the dusk team's endpoint, called by the server" },
  { route: "/api/bug-reports/status", reason: "the dusk team's endpoint, called by the server" },
  { prefix: "/api/opencode/", reason: "a dweb server's API, called by the server" },
  { route: "/api/repo/status", reason: "a dweb server's API, called by the server" },
  { route: "/api/command", reason: "a relay's API, called by the server" },
  { route: "/api/routines", reason: "automations: not in the action maps yet" },
  { prefix: "/api/routines/", reason: "automations: not in the action maps yet" },
  { prefix: "/api/routine-runs/", reason: "automations: not in the action maps yet" },
  { route: "/api/app-triggers", reason: "automations: not in the action maps yet" },
  { prefix: "/api/app-triggers/", reason: "automations: not in the action maps yet" },
  { route: "/api/admin-activity", reason: "activity logs: not in the action maps yet" },
  { route: "/api/admin-activity.csv", reason: "activity logs: not in the action maps yet" },
  { route: "/api/decisions", reason: "activity logs: not in the action maps yet" },
  { route: "/api/decisions.csv", reason: "activity logs: not in the action maps yet" },
  { route: "/api/bots/([\\w-]+)/activity", reason: "activity logs: not in the action maps yet" },
  { route: "/api/bots/([\\w-]+)/data(?:/(.+))?", reason: "a bot's data store: not in the action maps yet" },
  { route: "/api/workspace-backup", reason: "workspace backups: not in the action maps yet" },
  { prefix: "/api/workspace-backup/", reason: "workspace backups: not in the action maps yet" },
  { route: "/api/storage", reason: "storage cleanup: not in the action maps yet" },
  { route: "/api/storage/clean", reason: "storage cleanup: not in the action maps yet" },
  { route: "/api/settings/custom-domain", reason: "custom domain: not in the action maps yet" },
  { route: "/api/start-fresh", reason: "start fresh: not in the action maps yet" },
  { route: "/api/instances/([\\w.-]+)/leftover-files(/remove)?", reason: "engine leftovers: not in the action maps yet" },
];
