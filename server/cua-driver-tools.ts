import shipped from "./cua-driver-tools.json" with { type: "json" };
import { listsComputerTool } from "./computer-tool-list.ts";

export const CUA_DRIVER_TOOLS_VERSION: string = shipped.version;

export const SANDBOX_DESKTOP_TOOLS: unknown[] = shipped.tools.filter((tool) => listsComputerTool(tool.name, true));

export const SANDBOX_DESKTOP_TOOLS_KEY = `sandbox:${shipped.version}`;
