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
  showWorkModeBadge: boolean;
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
  showWorkModeBadge: true,
};

export type RangePeriod = 'today' | 'week' | 'month' | 'year';
export type BootView = 'overview' | 'activity' | 'habits';
export type ViewTab = RangePeriod | 'activity' | 'habits';
export type GroupByMode = 'project' | 'tag' | 'task' | 'work_status';
export type WorkModeFilter = 'all' | 'working' | 'non_working';
export type WorkClassification = 'working' | 'non_working';
export type WorkTagConflictRule = 'working_wins' | 'non_working_wins';
export type NonWorkGanttStyle = 'stripes' | 'hollow';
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
  workingTagIds: string[];
  nonWorkingTagIds: string[];
  workingProjectIds: string[];
  nonWorkingProjectIds: string[];
  defaultWorkClassification: WorkClassification;
  workTagConflictRule: WorkTagConflictRule;
  defaultWorkMode: WorkModeFilter;
  selectedWorkMode: WorkModeFilter;
  nonWorkGanttStyle: NonWorkGanttStyle;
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
  workingTagIds: [],
  nonWorkingTagIds: [],
  workingProjectIds: [],
  nonWorkingProjectIds: [],
  defaultWorkClassification: 'working',
  workTagConflictRule: 'working_wins',
  defaultWorkMode: 'all',
  selectedWorkMode: 'all',
  nonWorkGanttStyle: 'stripes',
  hoverIdleRefreshSeconds: 180,
  notesCompressionMode: 'after_days',
  notesCompressionDays: 7,
  toggles: { ...DEFAULT_TOGGLES },
};

export type DeviceLayoutMode = 'auto' | 'desktop' | 'mobile';
export type PowerPresetId = 'full' | 'balanced' | 'ultra' | 'custom';
export type HeartbeatIntervalMinutes = 0 | 5 | 10 | 15 | 30;
export type BackupReminderDays = 0 | 7 | 14 | 30;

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
  backupReminderDays: BackupReminderDays;
}

export interface RegisteredHooksState {
  actionHook: boolean;
  taskEventHooks: boolean;
}
