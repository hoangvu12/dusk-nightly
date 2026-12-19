import { DEFAULT_BOT_BODY, type DuskBodyId } from "../shared/body-migration.ts";
import { TAKO_LOOK_IDS, type TakoLookId } from "../shared/tako-looks.ts";
import { MAUS_COLOR_NAMES, type MausColor } from "../shared/wire.ts";

export const STARTER_COLORS: readonly MausColor[] = MAUS_COLOR_NAMES.filter((color) => color !== "silver" && color !== "chrome");
const ROTATION: readonly MausColor[] = ["green", "blue", "red", "orange", "purple", "cyan", "pink", "yellow", "teal", "coral"];

/** The colour of the bot made `index`-th when nothing else picks one. */
export const rotationColor = (index: number): MausColor => ROTATION[index % ROTATION.length]!;

const pick = <T>(pool: readonly T[], random: () => number): T => pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))]!;

/** A new bot's first look: always the mascot's own shape wearing a random look, in a random colour no bot here wears yet when one is left. */
export function freshLook(
  bots: ReadonlyArray<{ color: MausColor }>,
  random: () => number = Math.random,
): { color: MausColor; mascotBody: DuskBodyId; look: TakoLookId } {
  const unworn = STARTER_COLORS.filter((color) => !bots.some((bot) => bot.color === color));
  return { color: pick(unworn.length ? unworn : STARTER_COLORS, random), mascotBody: DEFAULT_BOT_BODY, look: pick(TAKO_LOOK_IDS, random) };
}
