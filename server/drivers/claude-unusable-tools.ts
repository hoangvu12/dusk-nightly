// Built-in Claude Code tools that work only in Claude Code's own terminal or app, yet ride every model call of a bot turn at
// about 4,900 tokens: Workflow runs in the background, which a turn turns off, and needs a person opting in at /workflows;
// ScheduleWakeup paces a /loop, where a bot has wait_until; ReportFindings draws in a host UI there is none of; ListAgents
// lists this machine's other Claude sessions. An engine or a guest turn that lists its own tools has left them out already,
// and a bot that inherits this machine's setup keeps them.
const TERMINAL_ONLY = ["Workflow", "ScheduleWakeup", "ReportFindings", "ListAgents"];
const CODING_SESSION_ONLY = ["Monitor", "EnterPlanMode", "ExitPlanMode", "EnterWorktree"];
const SHADOWED_BY_BOT_TOOL: Record<string, string> = {
  AskUserQuestion: "ask_user",
  CronCreate: "trigger",
  CronDelete: "delete_trigger",
  CronList: "trigger_info",
  SendMessage: "send_message",
  PushNotification: "message_person",
};

export const BUILT_INS_NO_BOT_CAN_USE: readonly string[] = [...TERMINAL_ONLY, ...Object.keys(SHADOWED_BY_BOT_TOOL), ...CODING_SESSION_ONLY];

export function unusableBuiltIns(turn: { isolated: boolean; listsTools: boolean; guest: boolean }): readonly string[] {
  return turn.isolated && !turn.listsTools && !turn.guest ? BUILT_INS_NO_BOT_CAN_USE : [];
}
