import { describe, expect, it } from "vitest";
import { availableTools, catalogProfileFromEnv } from "./agents-catalog.ts";

type Schema = { properties: Record<string, unknown>; required?: string[] };

function startThread(env: Record<string, string>) {
  const tool = availableTools(catalogProfileFromEnv({ DUSK_COMPUTER_SELECTION: "1", ...env })).find((one) => one.name === "start_thread");
  return tool && { description: tool.description, schema: tool.inputSchema as Schema };
}

describe("start_thread with other devices", () => {
  it("is a group chat's tool, with an optional device", () => {
    const room = startThread({ DUSK_ROOM: "1", DUSK_DEVICES: "1" })!;
    expect(room.schema.properties).toHaveProperty("device");
    expect(room.schema.required).not.toContain("device");
    expect(startThread({ DUSK_ROOM: "1" })!.schema.properties).not.toHaveProperty("device");
  });

  it("is offered in a direct chat only to start a thread on another device", () => {
    expect(startThread({})).toBeUndefined();
    const direct = startThread({ DUSK_DEVICES: "1" })!;
    expect(direct.schema.required).toContain("device");
    expect(direct.description).toMatch(/^Start a thread on another of your devices/);
    expect(direct.description).not.toMatch(/separate job on yourself/);
  });
});
