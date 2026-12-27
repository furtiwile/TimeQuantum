import {
  DEFAULT_CONFIG,
  DEFAULT_PREFS,
  DEFAULT_TOGGLES,
  GroupByMode,
  NonWorkGanttStyle,
  NotesCompressionMode,
  PluginConfig,
  UiPreferences,
  WorkClassification,
  WorkModeFilter,
  WorkTagConflictRule,
  WorkdayDriftLineMode,
} from '../types/config';
import { sanitizeNumberMap, sanitizeStringArray } from './sanitizers';

export function normalizeConfig(raw: Record<string, unknown> | null | undefined): PluginConfig {
  const num = (key: keyof PluginConfig, min: number, max: number): number => {
    const val = raw?.[key];
    const n = typeof val === 'number' && Number.isFinite(val) ? Math.round(val) : (DEFAULT_CONFIG[key] as number);
    return Math.min(max, Math.max(min, n));
  };
  const bool = (key: keyof PluginConfig): boolean => {
    const val = raw?.[key];
    return typeof val === 'boolean' ? val : (DEFAULT_CONFIG[key] as boolean);
  };
  const rawMode = raw?.workdayDriftLines;
  const workdayDriftLines: WorkdayDriftLineMode =
    rawMode === 'avg' ||
    rawMode === 'median' ||
    rawMode === 'earliest_latest' ||
    rawMode === 'p25_p75' ||
    rawMode === 'none'
      ? rawMode
      : DEFAULT_CONFIG.workdayDriftLines;
  return {
    maxBreakGapMinutes: num('maxBreakGapMinutes', 10, 360),
    minSessionSeconds: num('minSessionSeconds', 0, 600),
    dailyGoalMinutes: num('dailyGoalMinutes', 30, 960),
    deepWorkThresholdMinutes: num('deepWorkThresholdMinutes', 10, 120),
    retentionMonths: num('retentionMonths', 1, 60),
    onlyActiveDaysInAverages: bool('onlyActiveDaysInAverages'),
    minActiveDayMinutes: num('minActiveDayMinutes', 1, 480),
    autoMonthlyBackup: bool('autoMonthlyBackup'),
    groupRecurringTasks: bool('groupRecurringTasks'),
    workdayDriftLines,
    ganttRoundMinutes: num('ganttRoundMinutes', 1, 120),
    ganttPaddingMinutes: num('ganttPaddingMinutes', 0, 60),
    ganttPaddingAmountMinutes: num('ganttPaddingAmountMinutes', 0, 120),
  };
}

export function clampHoverIdleSeconds(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(3600, Math.max(0, Math.round(raw)))
    : DEFAULT_PREFS.hoverIdleRefreshSeconds;
}

export function clampNotesCompressionDays(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(3650, Math.max(1, Math.round(raw)))
    : DEFAULT_PREFS.notesCompressionDays;
}

export function normalizeNotesCompressionMode(raw: unknown): NotesCompressionMode {
  return raw === 'off' || raw === 'after_days' || raw === 'always'
    ? raw
    : DEFAULT_PREFS.notesCompressionMode;
}

export function isGroupByMode(val: unknown): val is GroupByMode {
  return val === 'project' || val === 'tag' || val === 'task' || val === 'work_status';
}

export function normalizePrefs(raw: unknown): UiPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PREFS, toggles: { ...DEFAULT_TOGGLES } };
  }
  const r = raw as Partial<UiPreferences>;
  const activeTab =
    r.activeTab === 'today' ||
    r.activeTab === 'week' ||
    r.activeTab === 'month' ||
    r.activeTab === 'year' ||
    r.activeTab === 'activity' ||
    r.activeTab === 'habits'
      ? r.activeTab
      : DEFAULT_PREFS.activeTab;
  const selectedPeriod =
    r.selectedPeriod === 'today' ||
    r.selectedPeriod === 'week' ||
    r.selectedPeriod === 'month' ||
    r.selectedPeriod === 'year'
      ? r.selectedPeriod
      : activeTab === 'activity' || activeTab === 'habits'
        ? 'month'
        : activeTab;
  const isWorkMode = (val: unknown): val is WorkModeFilter =>
    val === 'all' || val === 'working' || val === 'non_working';
  const groupBy = isGroupByMode(r.groupBy) ? r.groupBy : DEFAULT_PREFS.groupBy;
  const toggles = { ...DEFAULT_TOGGLES };
  if (r.toggles && typeof r.toggles === 'object') {
    for (const k of Object.keys(DEFAULT_TOGGLES) as Array<keyof typeof DEFAULT_TOGGLES>) {
      if (typeof r.toggles[k] === 'boolean') {
        toggles[k] = r.toggles[k];
      }
    }
  }
  const defaultView =
    r.defaultView === 'overview' || r.defaultView === 'activity' || r.defaultView === 'habits'
      ? r.defaultView
      : DEFAULT_PREFS.defaultView;
  const defaultPeriod =
    r.defaultPeriod === 'today' ||
    r.defaultPeriod === 'week' ||
    r.defaultPeriod === 'month' ||
    r.defaultPeriod === 'year'
      ? r.defaultPeriod
      : DEFAULT_PREFS.defaultPeriod;
  const defaultGroupBy = isGroupByMode(r.defaultGroupBy) ? r.defaultGroupBy : DEFAULT_PREFS.defaultGroupBy;
  const defaultWorkClassification: WorkClassification =
    r.defaultWorkClassification === 'working' || r.defaultWorkClassification === 'non_working'
      ? r.defaultWorkClassification
      : DEFAULT_PREFS.defaultWorkClassification;
  const workTagConflictRule: WorkTagConflictRule =
    r.workTagConflictRule === 'working_wins' || r.workTagConflictRule === 'non_working_wins'
      ? r.workTagConflictRule
      : DEFAULT_PREFS.workTagConflictRule;
  const defaultWorkMode = isWorkMode(r.defaultWorkMode) ? r.defaultWorkMode : DEFAULT_PREFS.defaultWorkMode;
  const selectedWorkMode = isWorkMode(r.selectedWorkMode) ? r.selectedWorkMode : DEFAULT_PREFS.selectedWorkMode;
  const nonWorkGanttStyle: NonWorkGanttStyle =
    r.nonWorkGanttStyle === 'stripes' || r.nonWorkGanttStyle === 'hollow'
      ? r.nonWorkGanttStyle
      : DEFAULT_PREFS.nonWorkGanttStyle;
  const topBarMode =
    r.topBarMode === 'static' || r.topBarMode === 'sticky' || r.topBarMode === 'smart_hide'
      ? r.topBarMode
      : DEFAULT_PREFS.topBarMode;
  return {
    schema: 1,
    activeTab,
    selectedPeriod,
    defaultView,
    defaultPeriod,
    defaultGroupBy,
    defaultProjectId: typeof r.defaultProjectId === 'string' ? r.defaultProjectId : 'all',
    defaultTagId: typeof r.defaultTagId === 'string' ? r.defaultTagId : 'all',
    topBarMode,
    projectWeeklyGoals: sanitizeNumberMap(r.projectWeeklyGoals),
    groupBy,
    selectedProjectId: typeof r.selectedProjectId === 'string' ? r.selectedProjectId : 'all',
    selectedTagId: typeof r.selectedTagId === 'string' ? r.selectedTagId : 'all',
    workingTagIds: sanitizeStringArray(r.workingTagIds),
    nonWorkingTagIds: sanitizeStringArray(r.nonWorkingTagIds),
    workingProjectIds: sanitizeStringArray(r.workingProjectIds),
    nonWorkingProjectIds: sanitizeStringArray(r.nonWorkingProjectIds),
    defaultWorkClassification,
    workTagConflictRule,
    defaultWorkMode,
    selectedWorkMode,
    nonWorkGanttStyle,
    hoverIdleRefreshSeconds: clampHoverIdleSeconds(r.hoverIdleRefreshSeconds),
    notesCompressionMode: normalizeNotesCompressionMode(r.notesCompressionMode),
    notesCompressionDays: clampNotesCompressionDays(r.notesCompressionDays),
    toggles,
  };
}
