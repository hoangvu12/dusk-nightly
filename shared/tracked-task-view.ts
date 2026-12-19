/** What the app may show of a bot's tracked task: never its private notes, only the first line of its body. */
export interface TrackedTaskView {
  botId: string;
  key: string;
  title: string;
  status: "queued" | "started" | "review" | "done" | "canceled";
  firstLine: string;
  updatedAt: number;
  /** The conversation the task was asked in. */
  originThreadId: string;
  /** The thread doing the work, once one started. */
  workerThreadId?: string;
  links: Array<{ kind: "pr" | "url"; url: string; label?: string }>;
  archived: boolean;
}

export const TRACKED_TASKS_FRAME = "trackedTasks";
