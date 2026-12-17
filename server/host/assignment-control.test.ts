import { describe, expect, it } from "vitest";

import type { HandoffView } from "../coordinator.ts";
import type { BotRecord, Message } from "../store.ts";
import { ASSIGNMENT_READ_MAX_BYTES, createAssignmentControl, type AssignmentControlDeps } from "./assignment-control.ts";

const bot = (id: string, name: string) => ({ id, name }) as BotRecord;
const BOTS = new Map([["lead", bot("lead", "Lead")], ["coder", bot("coder", "Coder")], ["tester", bot("tester", "Tester")], ["other", bot("other", "Other")]]);

const node = (id: string, botId: string, threadId: string, patch: Partial<HandoffView> = {}): HandoffView => ({
  id, rootId: "root-1", threadId, botId, key: id, text: "", createdAt: 0, status: "running", result: "", reported: false, executions: 1,
  approvalGranted: false, kind: "assignment", restarts: 0, mode: "work", reply: "resume", level: "auto", ...patch,
});
const text = (i: number, role: "user" | "bot", said: string): Message => ({ id: `m${i}`, role, kind: "text", text: said }) as Message;

function setup(nodes: HandoffView[], rows: Message[] = [], patch: Partial<AssignmentControlDeps> = {}) {
  const calls = { cancel: [] as Array<[string, string, boolean]>, told: [] as string[], steered: [] as string[], restarted: [] as string[] };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const control = createAssignmentControl({
    node: (id) => byId.get(id), bot: (id) => BOTS.get(id), rows: () => rows, reachable: () => true, readable: () => true,
    steer: async (_sender, _thread, n, message) => { calls.steered.push(`${n.id}:${message}`); return true; },
    restart: (id, note) => { calls.restarted.push(`${id}:${note}`); return true; },
    cancel: (id, reason, byItsRequester) => { calls.cancel.push([id, reason, byItsRequester]); },
    told: (n, _sender, reason) => { calls.told.push(`${n.id}:${reason}`); },
    ...patch,
  });
  return { control, calls };
}

const lead = { sender: BOTS.get("lead")!, threadId: "lead-chat" };
const tree = () => [
  node("root-1", "lead", "lead-chat", { status: "source" }),
  node("work-1", "coder", "coder-work", { parentId: "root-1" }),
  node("work-2", "tester", "tester-work", { parentId: "work-1" }),
  node("work-3", "other", "other-work", { parentId: "root-9" }),
];

describe("assignment control: only work the asker's conversation handed out", () => {
  it("refuses an assignment outside the asker's delegation subtree and reaches one handed on under its own", async () => {
    const { control } = setup(tree(), [text(0, "bot", "working")]);
    expect(control.read(lead, { id: "work-3" })).toMatchObject({ status: 403 });
    expect(control.read(lead, { id: "nope-1" })).toMatchObject({ status: 404 });
    expect(control.read(lead, { id: "work-2" })).toMatchObject({ status: 200 });
    expect(await control.send(lead, { id: "work-3", message: "hi", mode: "steer" })).toMatchObject({ status: 403 });
    expect(control.cancel(lead, { id: "work-3" })).toMatchObject({ status: 403 });
  });

  it("refuses to read a conversation whose audience is not the asker's", () => {
    const { control } = setup(tree(), [], { readable: () => false });
    expect(control.read(lead, { id: "work-1" })).toMatchObject({ status: 403, error: expect.stringContaining("coordinate_bots") });
  });
});

describe("assignment_control read", () => {
  it("shows ten messages newest first and pages back with before; activity adds the steps from the start", () => {
    const rows = [text(0, "user", "Build the export"), { id: "m1", role: "bot", kind: "activity", tool: { name: "Bash", ok: true, output: "npm test" } } as Message,
      ...Array.from({ length: 11 }, (_, i) => text(i + 2, "bot", `Step ${i + 2}`))];
    const { control } = setup(tree(), rows);
    const first = control.read(lead, { id: "work-1" }).text!;
    expect(first).toContain("[12] @Coder: Step 12");
    expect(first.indexOf("[12]")).toBeLessThan(first.indexOf("[11]"));
    expect(first).not.toContain("[2]");
    expect(first).toContain("Older: before=3.");
    const older = control.read(lead, { id: "work-1", before: 3 }).text!;
    expect(older).toMatch(/\[2\] @Coder: Step 2\n\[0\] person: Build the export\nThat is the start\./);
    expect(control.read(lead, { id: "work-1", view: "activity", after: -1 }).text).toMatch(/\[0\] person: Build the export\n\[1\] step: Bash\nnpm test\n\[2\][\s\S]*More: after=9\./);
  });

  it("never returns more than the byte cap", () => {
    const rows = Array.from({ length: 100 }, (_, i) => text(i, "bot", "字".repeat(1_900)));
    const { control } = setup(tree(), rows);
    const page = control.read(lead, { id: "work-1" }).text!;
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(ASSIGNMENT_READ_MAX_BYTES);
    expect(page).toMatch(/Older: before=\d+\.$/);
  });
});

describe("assignment_control steer and restart", () => {
  it("steers a running turn, restarts it on request, and sends nothing to one not running", async () => {
    const nodes = tree();
    nodes.push(node("work-4", "tester", "tester-2", { parentId: "root-1", status: "completed" }));
    nodes.push(node("work-5", "tester", "tester-3", { parentId: "root-1", status: "waiting", question: "Which branch?" }));
    const { control, calls } = setup(nodes);
    expect(await control.send(lead, { id: "work-1", message: "Use v2", mode: "steer" })).toMatchObject({ status: 200, text: expect.stringContaining("between tool calls") });
    expect(await control.send(lead, { id: "work-1", message: "Start over", mode: "restart" })).toMatchObject({ status: 200 });
    expect(calls.steered).toEqual(["work-1:Use v2"]);
    expect(calls.restarted).toEqual([expect.stringMatching(/^work-1:.*restart of assignment work-1[\s\S]*"Start over"/)]);
    expect(await control.send(lead, { id: "work-4", message: "More", mode: "steer" })).toMatchObject({ status: 409, error: expect.stringContaining("new coordinate_bots") });
    expect(await control.send(lead, { id: "work-5", message: "main", mode: "steer" })).toMatchObject({ status: 409, error: expect.stringContaining('assignment_status id "work-5"') });
    expect(calls.steered).toHaveLength(1);
  });

  it("says so when the engine cannot take a message mid-turn", async () => {
    const { control } = setup(tree(), [], { steer: async () => false });
    expect(await control.send(lead, { id: "work-1", message: "Use v2", mode: "steer" })).toMatchObject({ status: 409, error: expect.stringContaining("restart") });
  });
});

describe("assignment_control cancel", () => {
  it("withdraws its own helper's work, stops a grandchild so its requester hears, tells each why, and leaves finished work alone", () => {
    const nodes = tree();
    nodes.push(node("work-6", "tester", "tester-4", { parentId: "root-1", status: "completed" }));
    const { control, calls } = setup(nodes);
    expect(control.cancel(lead, { id: "work-1", reason: "Run fewer" }).text).toContain("Nothing comes back from it.");
    expect(control.cancel(lead, { id: "work-2" }).text).toContain("@Coder, which handed it out, hears it was stopped.");
    expect(calls.cancel).toEqual([["work-1", "Run fewer", true], ["work-2", "Cancelled by @Lead", false]]);
    expect(calls.told).toEqual(["work-1:Run fewer", "work-2:Cancelled by @Lead"]);
    expect(control.cancel(lead, { id: "work-6" }).text).toContain("keeps its result");
    expect(calls.cancel).toHaveLength(2);
  });
});
