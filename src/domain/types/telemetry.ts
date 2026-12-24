/** [completedEpochSec, taskId, projectId, timeEstimateMs, timeSpentMs, createdEpochSec]. */
export type CompletionTuple = [number, string, string, number, number, number];

/** [atEpochSec, taskId, projectId, fromDay, toDay]. */
export type RescheduleTuple = [number, string, string, string, string];

/** 0 = done, 1 = skipped ("won't do"), 2 = missed (auto-replaced/overdue). */
export type RecurringOutcome = 0 | 1 | 2;

export const RECURRING_OUTCOME = {
  DONE: 0 as RecurringOutcome,
  SKIPPED: 1 as RecurringOutcome,
  MISSED: 2 as RecurringOutcome,
} as const;

/** [dayKey, repeatCfgId, outcome]. */
export type RecurringEventTuple = [string, string, RecurringOutcome];

export interface PendingRecurringEntry {
  taskId: string;
  repeatCfgId: string;
  dueDay: string;
  title: string;
}
