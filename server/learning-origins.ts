export interface LearningOriginsDeps {
  routineRun: (threadId: string) => { routineName: string } | null;
  /** The day watch and other proactive check-ins: they read and report, never teach. */
  heartbeat: (threadId: string) => boolean;
  internal: (threadId: string) => boolean;
  /** A conversation through the bot's API: no person's chat, only outside words. */
  apiThread: (threadId: string) => boolean;
}

export interface LearningOrigins {
  /** Whether a finished turn's tool steps count toward the bot's skill review: never a routine run's, whose saved
   * instructions already hold its steps. */
  countsForSkills(threadId: string): boolean;
  /** The routine a thread runs, for a skill review's transcript. */
  routineName(threadId: string): string | undefined;
}

export function createLearningOrigins(deps: LearningOriginsDeps): LearningOrigins {
  return {
    countsForSkills(threadId) {
      return !deps.internal(threadId) && !deps.heartbeat(threadId) && !deps.apiThread(threadId) && !deps.routineRun(threadId);
    },
    routineName(threadId) {
      return deps.routineRun(threadId)?.routineName;
    },
  };
}
