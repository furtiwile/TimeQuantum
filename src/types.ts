export type SessionKind = 0 | 1 | 2; // 0 = work, 1 = explicit_break, 2 = idle_discarded

/** Named values for `SessionTuple[SESSION_IDX.KIND]`. */
export const SESSION_KIND = {
  WORK: 0 as SessionKind,
  BREAK: 1 as SessionKind,
  IDLE_DISCARDED: 2 as SessionKind,
} as const;

/** Named indices for `SessionTuple` elements so callers avoid magic numbers. */
export const SESSION_IDX = {
  START_SEC: 0,
  DURATION_SEC: 1,
  TASK_ID: 2,
  PROJECT_ID: 3,
  KIND: 4,
} as const;

/**
 * Compact persisted session tuple:
 * [startEpochSec, durationSec, taskId, projectId, kind]
 */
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
  month: string; // 'YYYY-MM'
  workSec: number;
  breakSec: number;
  breakCount: number;
  sessionCount: number;
  deepWorkSec: number;
  contextSwitches: number;
  byProject: Record<string, number>;
  sessionBuckets: number[];
  breakBuckets: number[];
  hourTotalsSec: number[]; // length 24
}

export interface DeviceBlob {
  schema: 1;
  deviceId: string;
  updatedAt: number;
  sessions: SessionTuple[];
  summaries: Record<string, MonthlySummary>;
  taskTitles: Record<string, string>;
  projectTitles: Record<string, string>;
  activeSession?: ActiveSessionCheckpoint | null;
}

export interface PluginConfig {
  maxBreakGapMinutes: number;
  minSessionSeconds: number;
  dailyGoalMinutes: number;
  deepWorkThresholdMinutes: number;
  retentionMonths: number;
  onlyActiveDaysInAverages: boolean;
  minActiveDayMinutes: number;
  autoMonthlyBackup: boolean;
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
  showInsightContextSwitches: boolean;
  showInsightDeepWork: boolean;
  showInsightCallouts: boolean;
  showInsightPeriodComparison: boolean;
  showInsightWorkdaySpan: boolean;
  showInsightMarkdownReport: boolean;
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
  showInsightContextSwitches: true,
  showInsightDeepWork: true,
  showInsightCallouts: true,
  showInsightPeriodComparison: true,
  showInsightWorkdaySpan: true,
  showInsightMarkdownReport: true,
};

export type ViewTab = 'today' | 'week' | 'month' | 'year';
export type GroupByMode = 'project' | 'tag' | 'task';

export interface UiPreferences {
  schema: 1;
  activeTab: ViewTab;
  groupBy: GroupByMode;
  selectedProjectId: string; // 'all' or projectId
  selectedTagId: string; // 'all' or tagId
  toggles: VisualToggles;
}

export const DEFAULT_PREFS: UiPreferences = {
  schema: 1,
  activeTab: 'today',
  groupBy: 'project',
  selectedProjectId: 'all',
  selectedTagId: 'all',
  toggles: { ...DEFAULT_TOGGLES },
};

export interface MergedStoreData {
  sessions: SessionTuple[];
  summaries: Record<string, MonthlySummary>;
  taskTitles: Record<string, string>;
  projectTitles: Record<string, string>;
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
}

export interface HostSnapshot {
  config: PluginConfig;
  prefs: UiPreferences;
  dayContext: {
    todayStr: string;
    startOfNextDayDiffMs: number;
  };
  store: MergedStoreData;
}

export type HostMessage =
  | { type: 'getSnapshot' }
  | { type: 'savePrefs'; prefs: UiPreferences }
  | { type: 'importBackup'; payload: BackupPayload }
  | { type: 'pruneNow' }
  | { type: 'exportBackup' };
