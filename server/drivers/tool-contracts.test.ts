import { expect, it } from "vitest";
import { CHECKLIST_TOOL_DEFINITION } from "./agents-checklist-tool.ts";
import { PURCHASE_TOOL_DEFINITIONS } from "./agents-purchase-tools.ts";
import { withWorkerThreadTools } from "./agents-thread-messages.ts";

const described = (tools: readonly { name: string; description: string }[], name: string) => tools.find((tool) => tool.name === name)!.description;

it("asks for the person's tap before a purchase made any way, not only in a browser", () => {
  expect(described(PURCHASE_TOOL_DEFINITIONS, "confirm_purchase")).toContain("Required before any purchase's final step, in a browser, an app or an API");
});

it("starts bulk sends as the person only once their draft is approved", () => {
  expect(CHECKLIST_TOOL_DEFINITION.description).toContain("Sends as them begin only once their draft is approved.");
});

it("stops a named job's thread first and leaves all: true for a general stop or a teammate hand-off", () => {
  expect(described(withWorkerThreadTools([{ name: "start_thread", description: "" }]), "stop_thread")).toContain("Asked to stop a job they name, stop its thread first; a general stop, or a teammate hand-off (thread_id can't), takes all: true");
});
