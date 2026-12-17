import { describe, expect, it } from "vitest";

import { CUA_DRIVER_VERSION } from "./container-computer.ts";
import { CUA_DRIVER_TOOLS_VERSION, SANDBOX_DESKTOP_TOOLS } from "./cua-driver-tools.ts";

describe("the computer tools the build ships", () => {
  it("come from the driver version the desktops run", () => {
    expect(CUA_DRIVER_TOOLS_VERSION, "refresh server/cua-driver-tools.json with scripts/cua-driver-tools.mjs").toBe(CUA_DRIVER_VERSION);
  });

  it("list what the desktop bridge lists: the screen tools, without the driver's upkeep or its own browser", () => {
    const names = SANDBOX_DESKTOP_TOOLS.map((tool) => (tool as { name: string }).name);
    expect(names).toEqual(expect.arrayContaining(["launch_app", "get_window_state", "run_steps", "click", "type_text"]));
    expect(names).not.toContain("health_report");
    expect(names).not.toContain("browser_navigate");
  });
});
