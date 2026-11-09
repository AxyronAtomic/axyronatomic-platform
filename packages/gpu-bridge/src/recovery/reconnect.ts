export type JobState = "queued"|"assigned"|"running"|"checkpointing"|"recoverable"|"failed"|"completed";
export function nextStateOnDisconnect(state: JobState, hasCheckpoint: boolean): JobState {
  if (["completed","failed"].includes(state)) return state;
  if (["running","checkpointing","assigned"].includes(state)) return hasCheckpoint ? "recoverable" : "failed";
  return state;
}
