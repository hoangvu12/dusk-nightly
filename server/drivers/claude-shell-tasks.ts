import type { ClaudeCliVersion } from "./claude-cli-version.ts";

/** The first Claude CLI whose running command dusk moves to the background when the person sends mid-turn, with the
 * Agent SDK's `background_tasks` control request (`Query.backgroundTasks(toolUseId)`); the desktop app's own send-now
 * needs this version. */
export const CLAUDE_SEND_NOW_FLOOR: ClaudeCliVersion = [2, 1, 352];
const MOVES_PER_MESSAGE = 2;

export interface EndedShell {
  toolUseId: string;
  ok: boolean;
  summary: string;
}

interface Shell {
  toolUseId: string;
  background: boolean;
}

/** The main conversation's shell commands as the CLI's `task_*` frames report them. A message steered in while one runs
 * in the foreground moves it to the background through `moveToBackground`, at most twice per message, until a model call
 * reads the message. A command in the background stays an open step until its `task_notification`. */
export function claudeShellTasks(moveToBackground: ((toolUseId: string) => void) | null) {
  const shells = new Map<string, Shell>();
  const unread = new Map<string, number>();
  const moved = new Set<string>();

  const moveForUnread = () => {
    if (!moveToBackground) return;
    const waiting = [...unread].filter(([, left]) => left > 0);
    const targets = [...shells.values()].filter((shell) => !shell.background && !moved.has(shell.toolUseId));
    if (!waiting.length || !targets.length) return;
    for (const [uuid, left] of waiting) unread.set(uuid, left - 1);
    for (const shell of targets) {
      moved.add(shell.toolUseId);
      moveToBackground(shell.toolUseId);
    }
  };

  return {
    frame(o: any): EndedShell | undefined {
      if (o?.type !== "system" || typeof o.task_id !== "string") return undefined;
      if (o.subtype === "task_started") {
        if (o.task_type === "local_bash" && !o.parent_task_id && typeof o.tool_use_id === "string") {
          shells.set(o.task_id, { toolUseId: o.tool_use_id, background: o.is_backgrounded === true });
          moveForUnread();
        }
        return undefined;
      }
      const shell = shells.get(o.task_id);
      if (!shell) return undefined;
      if (o.subtype === "task_updated" && o.patch?.is_backgrounded === true) shell.background = true;
      if (o.subtype !== "task_notification") return undefined;
      shells.delete(o.task_id);
      return shell.background ? { toolUseId: shell.toolUseId, ok: o.status === "completed", summary: typeof o.summary === "string" ? o.summary : "" } : undefined;
    },
    /** Its tool_result only says it moved: the step ends with the command. */
    inBackground(toolUseId: string): boolean {
      return [...shells.values()].some((shell) => shell.background && shell.toolUseId === toolUseId);
    },
    running(): boolean {
      return [...shells.values()].some((shell) => shell.background);
    },
    steered(uuid: string): void {
      unread.set(uuid, MOVES_PER_MESSAGE);
      moveForUnread();
    },
    read(uuid: string): void {
      unread.delete(uuid);
    },
    turnEnded(): void {
      unread.clear();
      moved.clear();
    },
  };
}

export type ClaudeShellTasks = ReturnType<typeof claudeShellTasks>;
