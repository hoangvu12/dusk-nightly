/** The looks a bot can wear: one accessory in the body's own colour. Stored beside the body id, which older versions still read. */
export const TAKO_LOOK_IDS = [
  "plain", "halo", "top-hat", "bowler", "cowboy", "party-hat", "wizard", "santa",
  "beanie", "chef", "crown", "tiara", "grad-cap", "beret", "propeller", "straw-hat",
  "bow", "flower", "sprout", "leaf", "mushroom", "antenna", "feelers", "antlers",
  "horns", "unicorn", "bunny-ears", "shark-fin", "spikes", "flame", "curl", "buns",
  "headphones", "star", "heart", "moon", "bolt", "candle", "umbrella", "balloon",
  "flag", "wings", "planet", "cloud", "cherry", "drop", "note", "wind-up-key",
  "shades",
] as const;
export type TakoLookId = (typeof TAKO_LOOK_IDS)[number];

/** What an unknown or missing look draws as. */
export const DEFAULT_TAKO_LOOK: TakoLookId = "plain";

/** Runtime-safe read of an untrusted persisted or streamed look id. */
export function takoLookId(value: unknown): TakoLookId {
  return (TAKO_LOOK_IDS as readonly unknown[]).includes(value) ? (value as TakoLookId) : DEFAULT_TAKO_LOOK;
}
