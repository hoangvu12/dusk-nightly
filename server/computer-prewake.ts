import { toolSurfaceKind } from "../shared/tool-surface.ts";
import type { WireMessage } from "../shared/wire.ts";
import type { ComputerRelay, RelayOwner } from "./vps-computer-relay.ts";

type HistoryRow = Pick<WireMessage, "role" | "kind" | "turnId" | "tool" | "id">;
const lastComputerTurns = new Map<string, boolean>();
const likelyThisTurn = new Map<string, boolean>();

export interface ComputerPrewakeInput {
  botId?: string;
  place: "cloud" | "auto" | "local" | "vm" | "off" | undefined;
  ownComputer: boolean;
  enabled: boolean;
  personMessage: string;
  personChoseComputer?: boolean;
  history: readonly HistoryRow[];
  currentMessageId?: string;
}

export function lastTurnUsedComputer(history: readonly HistoryRow[], currentMessageId?: string): boolean {
  const boundary = currentMessageId ? history.findIndex(row => row.id === currentMessageId) : -1;
  const end = boundary < 0 ? history.length : boundary;
  let turnId: string | undefined;
  for (let index = end - 1; index >= 0; index--) {
    const row = history[index]!;
    if (row.role === "user" && !turnId) return false;
    if (row.role !== "bot") continue;
    if (row.turnId) {
      turnId ??= row.turnId;
      if (row.turnId !== turnId) return false;
    }
    if (row.tool && toolSurfaceKind(row.tool.name) === "computer") return true;
  }
  return false;
}

export function rememberComputerTurn(botId: string, history: readonly HistoryRow[], turnId: string): void {
  lastComputerTurns.set(botId, history.some(row => row.turnId === turnId && row.role === "bot" && row.tool && toolSurfaceKind(row.tool.name) === "computer"));
}

const ownComputerHere = (input: ComputerPrewakeInput) =>
  input.enabled && input.ownComputer && (input.place === undefined || input.place === "auto" || input.place === "cloud");
const asksForComputer = (message: string) => /\b(?:computer|desktop|screen|screenshot)\b/i.test(message);

export function computerLikely(input: ComputerPrewakeInput): boolean {
  const likely = ownComputerHere(input) && (asksForComputer(input.personMessage)
    || ((input.botId ? lastComputerTurns.get(input.botId) : undefined) ?? lastTurnUsedComputer(input.history, input.currentMessageId)));
  if (input.botId) likelyThisTurn.set(input.botId, likely);
  return likely;
}

export function takeComputerLikely(botId: string): boolean {
  const likely = likelyThisTurn.get(botId) ?? false;
  likelyThisTurn.delete(botId);
  return likely;
}

const wantsComputerNow = (input: ComputerPrewakeInput) =>
  input.personChoseComputer ? computerLikely(input) : ownComputerHere(input) && asksForComputer(input.personMessage);

export function prewakeComputer(relay: Pick<ComputerRelay, "asleep" | "wake">, owner: RelayOwner, input: ComputerPrewakeInput): void {
  if (wantsComputerNow(input) && relay.asleep(owner)) void relay.wake(owner).catch(() => {});
}
