/** What a computer is reached through: an SSH box holding one Desktop per bot, or E2B giving each bot its own sandbox. */
export type ComputerKind = "ssh" | "e2b";

/** One computer the owner added once in Settings, kept on Home. Its key or token stays in the vault and is never sent back. */
export interface WireComputer {
  id: string;
  kind: ComputerKind;
  name: string;
  /** `user@host:port` as the owner typed it, without the parts left out; `E2B` for an E2B computer. */
  address: string;
  /** The bot setting `vpsAlias` that puts a bot's Desktop on this computer. */
  alias: string;
}

/** `GET /api/computers`. */
export interface ComputersView {
  computers: WireComputer[];
}

/** `POST /api/computers`. `secret` is the SSH private key, or the E2B API key when `kind` is `e2b` (then `address` is unused). */
export interface NewComputer {
  kind?: ComputerKind;
  name: string;
  address: string;
  secret: string;
}

export const COMPUTER_ALIAS_PREFIX = "dusk-computer-";
export const E2B_COMPUTER_ALIAS_PREFIX = "dusk-e2b-";
