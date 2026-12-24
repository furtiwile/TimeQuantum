import type {
  ActiveSessionCheckpoint,
  DeviceSessionBucket,
  HabitRecord,
  MonthlySummary,
  SessionKind,
  SessionTuple,
} from './session';
import type {
  CompletionTuple,
  PendingRecurringEntry,
  RecurringEventTuple,
  RescheduleTuple,
} from './telemetry';
import type {
  DevicePowerPrefs,
  NotesCompressionMode,
  NotesStorageInfo,
  PluginConfig,
  RegisteredHooksState,
  UiPreferences,
} from './config';

export interface MergedStoreData {
  sessions: SessionTuple[];
  summaries: Record<string, MonthlySummary>;
  taskTitles: Record<string, string>;
  projectTitles: Record<string, string>;
  taskParents: Record<string, string>;
  taskTags: Record<string, string[]>;
  tagTitles: Record<string, string>;
  dailyGoals: Record<string, number>;
  completions: CompletionTuple[];
  reschedules: RescheduleTuple[];
  recurringEvents: RecurringEventTuple[];
  recurringTitles: Record<string, string>;
  pendingRecurring: Record<string, PendingRecurringEntry>;
  planSnapshots: Record<string, string[]>;
  deviceBuckets: DeviceSessionBucket[];
  ownDeviceId: string;
  ownDeviceLabel: string;
  taskNotes: Record<string, string>;
  notesStorage?: NotesStorageInfo;
  habits: Record<string, HabitRecord>;
  deletedHabitIds: string[];
  deletedSessionKeys: string[];
  activeSession: ActiveSessionCheckpoint | null;
  deviceCount: number;
  pendingRollupCount: number;
  oldestSessionMonth: string | null;
}

export interface BackupPayload {
  schema: 1;
  exportedAt: string;
  pluginVersion: string;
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
  deviceBuckets?: DeviceSessionBucket[];
  taskNotes?: Record<string, string>;
  habits?: Record<string, HabitRecord>;
  deletedHabitIds?: string[];
  deletedSessionKeys?: string[];
}

export interface DayContext {
  todayStr: string;
  startOfNextDayDiffMs: number;
}

export interface HostSnapshot {
  config: PluginConfig;
  prefs: UiPreferences;
  powerPrefs: DevicePowerPrefs;
  registeredHooks: RegisteredHooksState;
  dayContext: DayContext;
  store: MergedStoreData;
}

export type HostMessage =
  | { type: 'getSnapshot'; isBackground?: boolean }
  | { type: 'savePrefs'; prefs: UiPreferences }
  | { type: 'saveDevicePowerPrefs'; powerPrefs: DevicePowerPrefs }
  | { type: 'importBackup'; payload: BackupPayload }
  | { type: 'pruneNow' }
  | { type: 'exportBackup' }
  | { type: 'deleteHabit'; habitId: string }
  | { type: 'restoreHabit'; habitId: string }
  | { type: 'deleteDisabledHabits' }
  | {
      type: 'upsertSession';
      originalKey?: string;
      startSec: number;
      durationSec: number;
      taskId: string;
      title: string;
      projectId: string;
      projectTitle: string;
      kind: SessionKind;
      note?: string;
    }
  | { type: 'deleteSession'; key: string }
  | { type: 'splitSession'; key: string; splitAtSec: number; gapSec?: number }
  | { type: 'mergeSessions'; keyA: string; keyB: string }
  | { type: 'editHabit'; habitId: string; title?: string; dayKey: string; value: number }
  | { type: 'estimateNotesStorage' }
  | { type: 'applyNotesCompression'; mode: NotesCompressionMode; days: number }
  | { type: 'setDeviceLabel'; label: string };
