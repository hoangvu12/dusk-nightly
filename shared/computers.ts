/** What a computer is reached through. */
export type ComputerKind = "ssh";

/** One computer the owner added once in Settings, kept on Home. Its key or token stays in the vault and is never sent back. */
export interface WireComputer {
  id: string;
  kind: ComputerKind;
  name: string;
  /** `user@host:port` as the owner typed it, without the parts left out. */
  address: string;
  /** The bot setting `vpsAlias` that puts a bot's Desktop on this computer. */
  alias: string;
}

/** `GET /api/computers`. */
export interface ComputersView {
  computers: WireComputer[];
}

/** `POST /api/computers`. `secret` is the SSH private key. */
export interface NewComputer {
  name: string;
  address: string;
  secret: string;
}

export const COMPUTER_ALIAS_PREFIX = "dusk-computer-";
