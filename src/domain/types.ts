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
  deletedHabitIds?: string[];
  deletedSessionKeys?: string[];
  activeSession?: ActiveSessionCheckpoint | null;
}

export type WorkdayDriftLineMode = 'avg' | 'median' | 'earliest_latest' | 'p25_p75' | 'none';

export interface PluginConfig {
  maxBreakGapMinutes: number;
  minSessionSeconds: number;
  dailyGoalMinutes: number;
  deepWorkThresholdMinutes: number;
  retentionMonths: number;
  onlyActiveDaysInAverages: boolean;
  minActiveDayMinutes: number;
  autoMonthlyBackup: boolean;
  groupRecurringTasks: boolean;
  workdayDriftLines: WorkdayDriftLineMode;
  ganttRoundMinutes: number;
  ganttPaddingMinutes: number;
  ganttPaddingAmountMinutes: number;
}

export const DEFAULT_CONFIG: PluginConfig = {
  maxBreakGapMinutes: 90,
  minSessionSeconds: 30,
  dailyGoalMinutes: 360,
  deepWorkThresholdMinutes: 25,
  retentionMonths: 12,
  onlyActiveDaysInAverages: true,
  minActiveDayMinutes: 15,
  autoMonthlyBackup: false,
  groupRecurringTasks: true,
  workdayDriftLines: 'avg',
  ganttRoundMinutes: 30,
  ganttPaddingMinutes: 15,
  ganttPaddingAmountMinutes: 30,
};

export interface VisualToggles {
  showChartGantt: boolean;
  showChartDailyBars: boolean;
  showChartHistograms: boolean;
  showChartHourHeatmap: boolean;
  showChartEstimateAccuracy: boolean;
  showChartMonthCalendar: boolean;
  showChartActivityLog: boolean;
  showChartFocusTrend: boolean;
  showChartTopTasks: boolean;
  showChartFatigueCurve: boolean;
  showChartFocusRatio: boolean;
  showChartWorkdayDrift: boolean;
  showChartYearOverview: boolean;
  showChartWeeklyTrend: boolean;
  showChartHabits: boolean;
  showChartVelocity: boolean;
  showChartTagTrend: boolean;
  showChartReschedule: boolean;
  showChartGoalHistory: boolean;
  showChartDeviceBreakdown: boolean;
  showChartPlanAdherence: boolean;
  showInsightContextSwitches: boolean;
  showInsightDeepWork: boolean;
  showInsightCallouts: boolean;
  showInsightPeriodComparison: boolean;
  showInsightWorkdaySpan: boolean;
  showCalloutFragmentedFocus: boolean;
  showCalloutLongStretch: boolean;
  showCalloutHighSwitching: boolean;
  showCalloutPeakWindow: boolean;
  showCalloutBestDeepWindow: boolean;
  showCalloutInterruptedTask: boolean;
  showFeatureSessionSplitMerge: boolean;
  showFeatureProjectGoals: boolean;
  showFeatureComparePeriods: boolean;
}

export const DEFAULT_TOGGLES: VisualToggles = {
  showChartGantt: true,
  showChartDailyBars: true,
  showChartHistograms: true,
  showChartHourHeatmap: true,
  showChartEstimateAccuracy: true,
  showChartMonthCalendar: true,
  showChartActivityLog: true,
  showChartFocusTrend: true,
  showChartTopTasks: true,
  showChartFatigueCurve: true,
  showChartFocusRatio: true,
  showChartWorkdayDrift: true,
  showChartYearOverview: true,
  showChartWeeklyTrend: true,
  showChartHabits: true,
  showChartVelocity: true,
  showChartTagTrend: true,
  showChartReschedule: true,
  showChartGoalHistory: true,
  showChartDeviceBreakdown: true,
  showChartPlanAdherence: true,
  showInsightContextSwitches: true,
  showInsightDeepWork: true,
  showInsightCallouts: true,
  showInsightPeriodComparison: true,
  showInsightWorkdaySpan: true,
  showCalloutFragmentedFocus: true,
  showCalloutLongStretch: true,
  showCalloutHighSwitching: true,
  showCalloutPeakWindow: true,
  showCalloutBestDeepWindow: true,
  showCalloutInterruptedTask: true,
  showFeatureSessionSplitMerge: true,
  showFeatureProjectGoals: true,
  showFeatureComparePeriods: true,
};

export type RangePeriod = 'today' | 'week' | 'month' | 'year';
export type BootView = 'overview' | 'activity' | 'habits';
export type ViewTab = RangePeriod | 'activity' | 'habits';
export type GroupByMode = 'project' | 'tag' | 'task';
export type TopBarMode = 'static' | 'sticky' | 'smart_hide';
export type NotesCompressionMode = 'off' | 'after_days' | 'always';

export interface NotesStorageInfo {
  recentBytes: number;
  archiveBytes: number;
  archiveCompressed: boolean;
  lastRollupDay: string | null;
}

export interface NotesCompressionEstimate {
  label: string;
  mode: NotesCompressionMode;
  days?: number;
  recentBytes: number;
  archiveBytes: number;
  totalBytes: number;
  savedBytes: number;
}

export interface NotesStorageEstimateReport {
  current: NotesStorageInfo;
  totalNotesCount: number;
  estimates: NotesCompressionEstimate[];
}

export interface UiPreferences {
  schema: 1;
  activeTab: ViewTab;
  selectedPeriod: RangePeriod;
  defaultView: BootView;
  defaultPeriod: RangePeriod;
  defaultGroupBy: GroupByMode;
  defaultProjectId: string;
  defaultTagId: string;
  topBarMode: TopBarMode;
  projectWeeklyGoals: Record<string, number>;
  groupBy: GroupByMode;
  selectedProjectId: string;
  selectedTagId: string;
  hoverIdleRefreshSeconds: number;
  notesCompressionMode: NotesCompressionMode;
  notesCompressionDays: number;
  toggles: VisualToggles;
}

export const DEFAULT_PREFS: UiPreferences = {
  schema: 1,
  activeTab: 'today',
  selectedPeriod: 'today',
  defaultView: 'overview',
  defaultPeriod: 'today',
  defaultGroupBy: 'project',
  defaultProjectId: 'all',
  defaultTagId: 'all',
  topBarMode: 'sticky',
  projectWeeklyGoals: {},
  groupBy: 'project',
  selectedProjectId: 'all',
  selectedTagId: 'all',
  hoverIdleRefreshSeconds: 180,
  notesCompressionMode: 'after_days',
  notesCompressionDays: 7,
  toggles: { ...DEFAULT_TOGGLES },
};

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

export type DeviceLayoutMode = 'auto' | 'desktop' | 'mobile';
export type PowerPresetId = 'full' | 'balanced' | 'ultra' | 'custom';
export type HeartbeatIntervalMinutes = 0 | 5 | 10 | 15 | 30;

export interface DevicePowerPrefs {
  preset: PowerPresetId;
  layoutMode: DeviceLayoutMode;
  heartbeatMinutes: HeartbeatIntervalMinutes;
  localOnlyHeartbeat: boolean;
  enableActionHook: boolean;
  enableTaskEventHooks: boolean;
  deferMaintenanceToUiOpen: boolean;
  syncNotesOnDevice: boolean;
  liveUiRefresh: boolean;
  lazyMountCharts: boolean;
  disableChartAnimations: boolean;
  capChartDpr: boolean;
  useDeviceChartOverrides: boolean;
  deviceChartToggles: Partial<VisualToggles>;
  deviceDefaultGroupBy: GroupByMode | 'inherit';
}

export interface RegisteredHooksState {
  actionHook: boolean;
  taskEventHooks: boolean;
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

export const STORAGE_KEYS = {
  DEVICE_KEY_PREFIX: 'ti:dev:',
  NOTES_KEY_PREFIX: 'ti:notes:',
  NOTES_RECENT_KEY_PREFIX: 'ti:notes-recent:',
  DEVICES_FALLBACK_KEY: 'ti:devices',
  PREFS_KEY: 'ti:prefs',
  DEVICE_SECRET_KEY: 'ti_device_id_v1',
  LAST_AUTO_BACKUP_KEY: 'ti_last_auto_backup_month_v1',
  LAST_NOTES_ROLLUP_DAY_KEY: 'ti_last_notes_rollup_day_v1',
  DEVICE_POWER_PREFS_KEY: 'ti_device_power_prefs_v1',
  ACTIVE_CHECKPOINT_KEY: 'ti_active_checkpoint_v1',
  LAST_MAINT_DAY_KEY: 'ti_last_maint_day_v1',
} as const;

declare const __PLUGIN_VERSION__: string | undefined;

export const PLUGIN_VERSION =
  typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev';
export const SESSION_BUCKET_EDGES_SEC = [300, 900, 1500, 2700, 3600, 5400];
export const BREAK_BUCKET_EDGES_SEC = [120, 300, 900, 1800, 3600];
