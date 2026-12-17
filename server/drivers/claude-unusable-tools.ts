// Built-in Claude Code tools that work only in Claude Code's own terminal or app, yet ride every model call of a bot turn at
// about 4,900 tokens: Workflow runs in the background, which a turn turns off, and needs a person opting in at /workflows;
// ScheduleWakeup paces a /loop, where a bot has wait_until; ReportFindings draws in a host UI there is none of; ListAgents
// lists this machine's other Claude sessions. An engine or a guest turn that lists its own tools has left them out already,
// and a bot that inherits this machine's setup keeps them.
// Claude Code 2.1.351 also lists tools that shadow a bot's own: AskUserQuestion (4,639 chars) beside dusk's ask_user,
// CronCreate/CronDelete/CronList beside trigger, SendMessage beside send_message, PushNotification beside message_person.
// Monitor watches background tasks a turn turns off, and plan mode and worktrees are coding-session steps.
export const BUILT_INS_NO_BOT_CAN_USE = ["Workflow", "ScheduleWakeup", "ReportFindings", "ListAgents",
  "AskUserQuestion", "CronCreate", "CronDelete", "CronList", "SendMessage", "PushNotification", "Monitor", "EnterPlanMode", "ExitPlanMode", "EnterWorktree"] as const;

export function unusableBuiltIns(turn: { isolated: boolean; listsTools: boolean; guest: boolean }): readonly string[] {
  return turn.isolated && !turn.listsTools && !turn.guest ? BUILT_INS_NO_BOT_CAN_USE : [];
}
