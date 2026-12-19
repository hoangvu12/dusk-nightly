import { describe, expect, it } from "vitest";

import { claudeShellTasks } from "./claude-shell-tasks.ts";

const started = (n: number) => ({ type: "system", subtype: "task_started", task_id: `task-${n}`, tool_use_id: `tool-${n}`, task_type: "local_bash", is_backgrounded: false });
const backgrounded = (n: number) => ({ type: "system", subtype: "task_updated", task_id: `task-${n}`, patch: { is_backgrounded: true } });

describe("claudeShellTasks", () => {
  it("moves the commands that run while a message is unread at most twice for that message", () => {
    const moved: string[] = [];
    const shells = claudeShellTasks((toolUseId) => moved.push(toolUseId));
    shells.frame(started(1));
    shells.steered("message-1");
    shells.frame(backgrounded(1));
    shells.frame(started(2));
    shells.frame(backgrounded(2));
    shells.frame(started(3));
    expect(moved).toEqual(["tool-1", "tool-2"]);
  });

  it("moves nothing once the message is read", () => {
    const moved: string[] = [];
    const shells = claudeShellTasks((toolUseId) => moved.push(toolUseId));
    shells.steered("message-1");
    shells.read("message-1");
    shells.frame(started(1));
    expect(moved).toEqual([]);
  });
});
