import { DESKTOP_APP_COMMANDS, type DesktopAppCommand } from "../desktop-app.ts";
import { action, type Action, type Risk } from "./action.ts";

const entry = (id: string, command: DesktopAppCommand, title: string, risk: Risk) =>
  action(id, `${command.method} ${command.path}`, title, command.fields, { risk, otherDevice: true });

const C = DESKTOP_APP_COMMANDS;

export const DESKTOP_APP: readonly Action[] = [
  entry("desktop.set-open-at-login", C.openAtLogin, "Open the desktop app at login", "everyday"),
  entry("desktop.set-app-menu-entry", C.appMenuEntry, "Show the desktop app in the Linux app menu", "everyday"),
  entry("desktop.set-island-and-dock", C.islandAndDock, "Island and bot dock: on or off, size and display", "everyday"),
  entry("desktop.set-talk-shortcut", C.talkShortcut, "Hold-to-talk shortcut and its key", "everyday"),
  entry("desktop.set-keep-awake", C.keepAwake, "Keep the computer awake before routines or while plugged in", "everyday"),
  entry("desktop.app-update.download", C.appUpdateDownload, "Check for and download a desktop app update", "everyday"),
  entry("desktop.app-update.restart", C.appUpdateRestart, "Restart the desktop app to install its update", "approval"),
  entry("desktop.firewall.check", C.firewallCheck, "See whether Windows Firewall keeps other devices from reaching this PC", "everyday"),
  entry("desktop.firewall.fix", C.firewallFix, "Let other devices through Windows Firewall to this PC, after one Windows admin prompt", "approval"),
  entry("desktop.set-outputs-here", C.sharedFilesOutputs, "Send bots' outputs to this computer", "everyday"),
  entry("desktop.answer-cloud-deletes", C.sharedFilesDeletes, "Answer files deleted on the Cloud: remove here too, or keep", "approval"),
  entry("desktop.open-workspace", C.workspaceOpen, "Switch the desktop app to another workspace", "everyday"),
  entry("desktop.remove-workspace", C.workspaceRemove, "Remove a server or Cloud from the desktop app's workspaces", "approval"),
  entry("desktop.set-workspace-color", C.workspaceColor, "Set the colour of the workspace the desktop app shows", "everyday"),
  entry("desktop.set-local-control", C.localControl, "Turn Linux local control on or off", "approval"),
  entry("desktop.set-cloud-mac", C.cloudMac, "Let my cloud bots use this Mac: on or off, when to ask, folders, screen", "approval"),
];
