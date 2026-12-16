export const DESKTOP_COMMANDS_WANTED: "duskbot:desktop-commands-wanted";
export const DESKTOP_COMMANDS_OFFER: "duskbot:desktop-commands";
export const DESKTOP_COMMAND: "duskbot:desktop-command";
export const DESKTOP_COMMAND_RESULT: "duskbot:desktop-command-result";

interface Port { postMessage(message: object): void }

export function createDesktopCommands(deps: { isCurrent: (proc: Port) => boolean }): {
  add(name: string, run: (input: Record<string, unknown>) => unknown): void;
  receive(proc: Port, message: unknown): boolean;
};
