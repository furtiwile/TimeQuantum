import type {
  CompletionTuple,
  PendingRecurringEntry,
  RecurringEventTuple,
  RescheduleTuple,
} from './telemetry';

export type SessionKind = 0 | 1 | 2;

export const SESSION_KIND = {
  WORK: 0 as SessionKind,
  BREAK: 1 as SessionKind,
  IDLE_DISCARDED: 2 as SessionKind,
} as const;

export const SESSION_IDX = {
  START_SEC: 0,
  DURATION_SEC: 1,
  TASK_ID: 2,
  PROJECT_ID: 3,
  KIND: 4,
} as const;

/** Compact persisted tuple: [startEpochSec, durationSec, taskId, projectId, kind]. */
export type SessionTuple = [number, number, string, string, SessionKind];

export interface ActiveSessionCheckpoint {
  taskId: string;
  taskTitle: string;
  projectId: string;
  projectTitle: string;
  startMs: number;
  startTimeSpentMs: number;
  lastHeartbeatMs: number;
  dayKey: string;
}

export interface MonthlySummary {
  month: string;
  workSec: number;
  breakSec: number;
  breakCount: number;
  sessionCount: number;
  deepWorkSec: number;
  contextSwitches: number;
  byProject: Record<string, number>;
  sessionBuckets: number[];
  breakBuckets: number[];
  hourTotalsSec: number[];
}

export interface HabitRecord {
  id: string;
  title: string;
  type: string;
  isEnabled?: boolean;
  countOnDay: Record<string, number>;
}

export interface DeviceSessionBucket {
  deviceId: string;
  label: string;
  sessions: SessionTuple[];
}

export interface DeviceBlob {
  schema: 1;
  deviceId: string;
  deviceLabel?: string;
  updatedAt: number;
  sessions: SessionTuple[];
  summaries: Record<string, MonthlySummary>;
  taskTitles: Record<string, string>;
  projectTitles: Record<string, string>;
  taskParents?: Record<string, string>;
  taskTags?: Record<string, string[]>;
  tagTitles?: Record<string, string>;
  dailyGoals?: Record<string, number>;
  completions?: CompletionTuple[];
  reschedules?: RescheduleTuple[];
  recurringEvents?: RecurringEventTuple[];
  recurringTitles?: Record<string, string>;
  pendingRecurring?: Record<string, PendingRecurringEntry>;
  planSnapshots?: Record<string, string[]>;
  habits?: Record<string, HabitRecord>;
  habitEditUpdatedAt?: Record<string, Record<string, number>>;
  noteUpdatedAt?: Record<string, number>;
  taskRepeatCfgIds?: Record<string, string>;
  deletedHabitIds?: string[];
  deletedSessionKeys?: string[];
  activeSession?: ActiveSessionCheckpoint | null;
}
