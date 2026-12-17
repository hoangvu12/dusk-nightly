import { describe, expect, it } from "vitest";
import { availableTools, catalogProfileFromEnv } from "./agents-catalog.ts";

type Schema = { properties: Record<string, unknown>; required?: string[] };

function startThread(env: Record<string, string>) {
  const tool = availableTools(catalogProfileFromEnv({ DUSK_COMPUTER_SELECTION: "1", ...env })).find((one) => one.name === "start_thread");
  return tool && { description: tool.description, schema: tool.inputSchema as Schema };
}

describe("start_thread", () => {
  it("is every conversation's tool, a direct chat's as much as a room's", () => {
    for (const env of [{}, { DUSK_ROOM: "1" }] as Array<Record<string, string>>) {
      const tool = startThread(env)!;
      expect(tool.description).toMatch(/^Open a thread of your own under this conversation/);
      expect(tool.schema.required).toEqual(["title", "message"]);
      expect(tool.schema.properties).not.toHaveProperty("device");
    }
  });

  it("takes an optional device when other devices are known", () => {
    for (const env of [{ DUSK_DEVICES: "1" }, { DUSK_ROOM: "1", DUSK_DEVICES: "1" }] as Array<Record<string, string>>) {
      const tool = startThread(env)!;
      expect(tool.schema.properties).toHaveProperty("device");
      expect(tool.schema.required).not.toContain("device");
      expect(tool.description).toContain("With device, the thread runs on another of your devices instead");
    }
  });
});
