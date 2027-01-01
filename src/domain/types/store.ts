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

export interface YearlyArchiveBlob {
  schema: 1;
  deviceId: string;
  year: string;
  updatedAt: number;
  sessions: SessionTuple[];
  taskTitles: Record<string, string>;
  projectTitles: Record<string, string>;
  taskParents: Record<string, string>;
  taskTags: Record<string, string[]>;
  tagTitles: Record<string, string>;
  taskNotes?: Record<string, string>;
  taskRepeatCfgIds?: Record<string, string>;
  dailyGoals: Record<string, number>;
  completions: CompletionTuple[];
  reschedules: RescheduleTuple[];
  recurringEvents: RecurringEventTuple[];
  recurringTitles: Record<string, string>;
  planSnapshots: Record<string, string[]>;
}

export interface ArchiveStorageInfo {
  years: string[];
  loadedYears: string[];
  archiveKeyCount: number;
  totalCompressedBytes: number;
}

export interface MergedStoreData {
  sessions: SessionTuple[];
  summaries: Record<string, MonthlySummary>;
  summariesByDevice?: Record<string, Record<string, MonthlySummary>>;
  taskTitles: Record<string, string>;
  projectTitles: Record<string, string>;
  taskParents: Record<string, string>;
  taskTags: Record<string, string[]>;
  tagTitles: Record<string, string>;
  taskRepeatCfgIds?: Record<string, string>;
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
  noteUpdatedAt?: Record<string, number>;
  notesStorage?: NotesStorageInfo;
  archiveInfo?: ArchiveStorageInfo;
  habits: Record<string, HabitRecord>;
  deletedHabitIds: string[];
  deletedSessionKeys: string[];
  activeSession: ActiveSessionCheckpoint | null;
  deviceCount: number;
  pendingRollupCount: number;
  oldestSessionMonth: string | null;
}

export type BackupRangeScope = 'all' | 'year' | '90d' | 'month';
export type BackupDeviceScope = 'all' | 'this_device';

export interface BackupExportOptions {
  includeSessions?: boolean;
  includeNotes?: boolean;
  includeHabits?: boolean;
  includeTelemetry?: boolean;
  includePrefs?: boolean;
  range?: BackupRangeScope;
  deviceScope?: BackupDeviceScope;
}

export interface LocalBackupReceipt {
  exportedAtMs: number;
  exportedDay: string;
  filename: string;
  scope: 'full' | 'custom';
  format: 'json.gz' | 'json';
  byteSize: number;
  sessionCount: number;
  noteCount: number;
  habitCount: number;
  dataHash: string;
  integrityHash: string;
}

export interface LocalBackupStatus {
  lastReceipt: LocalBackupReceipt | null;
  history: LocalBackupReceipt[];
  currentDataHash: string;
  currentSessionCount: number;
  currentNoteCount: number;
  currentHabitCount: number;
  deltaSessions: number;
  deltaNotes: number;
  deltaHabits: number;
  hasChangesSinceBackup: boolean;
  daysSinceLastBackup: number | null;
  reminderDays: number;
  isOverdue: boolean;
  lastAutoBackupMonth: string | null;
}

export interface BackupPayload {
  schema: 1;
  exportedAt: string;
  pluginVersion: string;
  integrityHash?: string;
  sessions: SessionTuple[];
  summaries: Record<string, MonthlySummary>;
  summariesByDevice?: Record<string, Record<string, MonthlySummary>>;
  prefs?: UiPreferences;
  taskTitles: Record<string, string>;
  projectTitles: Record<string, string>;
  taskParents?: Record<string, string>;
  taskTags?: Record<string, string[]>;
  tagTitles?: Record<string, string>;
  taskRepeatCfgIds?: Record<string, string>;
  dailyGoals?: Record<string, number>;
  completions?: CompletionTuple[];
  reschedules?: RescheduleTuple[];
  recurringEvents?: RecurringEventTuple[];
  recurringTitles?: Record<string, string>;
  pendingRecurring?: Record<string, PendingRecurringEntry>;
  planSnapshots?: Record<string, string[]>;
  deviceBuckets?: DeviceSessionBucket[];
  taskNotes?: Record<string, string>;
  noteUpdatedAt?: Record<string, number>;
  habits?: Record<string, HabitRecord>;
  habitEditUpdatedAt?: Record<string, Record<string, number>>;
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
  backupStatus?: LocalBackupStatus;
}

export type HostMessage =
  | { type: 'getSnapshot'; isBackground?: boolean; includeArchiveYears?: string[]; includeAllArchives?: boolean }
  | { type: 'savePrefs'; prefs: UiPreferences }
  | { type: 'saveDevicePowerPrefs'; powerPrefs: DevicePowerPrefs }
  | { type: 'importBackup'; payload: BackupPayload; restorePrefs?: boolean }
  | { type: 'pruneNow' }
  | { type: 'exportBackup'; options?: BackupExportOptions }
  | { type: 'recordLocalBackup'; receipt: LocalBackupReceipt }
  | { type: 'verifyBackup'; payload: BackupPayload }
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
  | { type: 'setDeviceLabel'; label: string }
  | { type: 'getDemoSpData' };
