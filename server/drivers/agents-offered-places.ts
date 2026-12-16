import { buildOffersPlace } from "../../shared/removed-places.ts";
import type { Surface } from "../../shared/wire.ts";
import type { CatalogProfile } from "./agents-catalog-profile.ts";

type PlaceChoice = { enum: string[]; description: string };
type CatalogTool = { name: string; inputSchema: { properties: Record<string, unknown> } };

export function withOfferedPlaces<T extends CatalogTool>(profile: Pick<CatalogProfile, "builtInBrowser">, tools: readonly T[]): T[] {
  if (profile.builtInBrowser === true) return [...tools];
  return tools.map((tool) => {
    if (tool.name !== "select_computer") return tool;
    const surface = tool.inputSchema.properties.surface as PlaceChoice;
    return { ...tool, inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, surface: {
      ...surface,
      enum: surface.enum.filter((place) => place === "auto" || buildOffersPlace(place as Surface, false)),
      description: surface.description.replace(", browser = built-in browser", ""),
    } } } };
  });
}
