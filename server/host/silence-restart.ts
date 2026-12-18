import type { RuntimeEvent } from "../contracts.ts";
import type { WatchedTurn } from "../turn-watchdog.ts";

const START_DELAY_MS = 400;

export function ranFor(ms: number): string {
  return ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`;
}

export interface SilenceRestartDeps {
  oneOnOneBot(threadId: string): string | null;
  enginePid(turn: WatchedTurn): number | undefined;
  stop(threadId: string, line: string): Promise<unknown>;
  carryOnHeld(threadId: string): boolean;
  carryOn(botId: string, threadId: string, note: string): Promise<unknown>;
  log(line: string): void;
  now?(): number;
  later?(run: () => void, ms: number): void;
}

export function restartedLine(silentMs: number): string {
  return `Restarted a step that had gone silent for ${ranFor(silentMs)}`;
}

export function silenceNote(tools: readonly string[], silentMs: number): string {
  return `[dusk bot: your work went silent for ${ranFor(silentMs)} while ${tools.map((tool) => JSON.stringify(tool)).join(", ")} ran, so it was restarted. Carry on with the task from where it stopped. That step may not have finished: check what it left before you use its result or run it again.]`;
}

function processState(pid: number | undefined): string {
  if (pid === undefined) return "no engine process";
  try {
    process.kill(pid, 0);
    return `engine pid ${pid} alive`;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM" ? `engine pid ${pid} alive` : `engine pid ${pid} gone`;
  }
}

export function createSilenceRestart(deps: SilenceRestartDeps) {
  const now = deps.now ?? Date.now;
  const later = deps.later ?? ((run: () => void, ms: number) => { setTimeout(run, ms).unref?.(); });
  const restarting = new Map<string, { botId: string; note: string }>();

  return {
    restartIfOneOnOne(turn: WatchedTurn, silentMs: number): boolean {
      const tools = [...turn.runningToolTitles.values()];
      const botId = deps.oneOnOneBot(turn.threadId);
      deps.log(`[turn] ${turn.threadId.slice(0, 8)}: engine silent for ${ranFor(silentMs)} with ${tools.join(", ")} open (last event ${new Date(now() - silentMs).toISOString()}, ${processState(deps.enginePid(turn))}); ${botId ? "restarting the turn" : "stopping it"}`);
      if (!botId) return false;
      restarting.set(turn.threadId, { botId, note: silenceNote(tools, silentMs) });
      void deps.stop(turn.threadId, restartedLine(silentMs)).catch(() => {});
      return true;
    },

    onEvent(event: RuntimeEvent): void {
      if (event.type !== "turn.completed" && event.type !== "session.exited") return;
      const { threadId } = event;
      const next = restarting.get(threadId);
      if (!next) return;
      restarting.delete(threadId);
      later(() => {
        if (deps.carryOnHeld(threadId) || deps.oneOnOneBot(threadId) !== next.botId) return;
        void deps.carryOn(next.botId, threadId, next.note).catch(() => {});
      }, START_DELAY_MS);
    },
  };
}
