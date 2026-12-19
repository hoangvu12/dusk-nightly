import { describe, expect, it } from "vitest";

import { roomSectionFromTool } from "./room-section-tool.ts";

describe("manage_room move_section", () => {
  const sections = ["Research", "Launch Team"];

  it("takes an existing section by its name in any case, and General for none", () => {
    expect(roomSectionFromTool("launch team", sections)).toEqual({ section: "Launch Team" });
    expect(roomSectionFromTool(" Research ", sections)).toEqual({ section: "Research" });
    expect(roomSectionFromTool("General", sections)).toEqual({ section: undefined });
    expect(roomSectionFromTool("", sections)).toEqual({ section: undefined });
  });

  it("never makes a section", () => {
    expect(roomSectionFromTool("New team", sections)).toMatchObject({ error: expect.stringContaining("propose_team_setup") });
    expect(roomSectionFromTool(undefined, sections)).toHaveProperty("error");
  });
});
