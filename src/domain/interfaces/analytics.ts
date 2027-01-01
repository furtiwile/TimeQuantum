import type {
  GroupByMode,
  NonWorkGanttStyle,
  RangePeriod,
  ViewTab,
  VisualToggles,
  WorkClassification,
  WorkModeFilter,
  WorkTagConflictRule,
} from '../types/config';
import type {
  DeviceBreakdownData,
  GoalHistoryData,
  PlanAdherenceData,
  RescheduleRecurringData,
  TagTrendData,
  VelocityData,
} from './telemetry';

export interface AnalyticsQuery {
  tab: ViewTab;
  period?: RangePeriod;
  anchorDay: string;
  groupBy: GroupByMode;
  selectedProjectId: string;
  selectedTagId: string;
  selectedWorkMode?: WorkModeFilter;
  workingTagIds?: string[];
  nonWorkingTagIds?: string[];
  workingProjectIds?: string[];
  nonWorkingProjectIds?: string[];
  defaultWorkClassification?: WorkClassification;
  workTagConflictRule?: WorkTagConflictRule;
  nonWorkGanttStyle?: NonWorkGanttStyle;
  startOfNextDayDiffMs: number;
  nowMs: number;
  toggles?: Partial<VisualToggles>;
}

export interface GanttSegment {
  dayKey: string;
  rowIndex: number;
  startMin: number;
  endMin: number;
  startSec: number;
  endSec: number;
  rawDurationSec: number;
  sessionKey: string;
  durationSec: number;
  kind: 'work' | 'break' | 'idle' | 'live';
  label: string;
  parentTitle?: string;
  hasNotes?: boolean;
  isNonWork?: boolean;
  projectId: string;
  projectName?: string;
  color: string;
  taskId: string;
}

export interface GanttData {
  rows: string[];
  segments: GanttSegment[];
  minMinute: number;
  maxMinute: number;
  isLive: boolean;
  nonWorkStyle?: NonWorkGanttStyle;
}

export interface DailyBarSeries {
  id: string;
  name: string;
  color: string;
  valuesMin: number[];
}

export interface DailyBarsData {
  days: string[];
  series: DailyBarSeries[];
  goalMinutes: number;
  dailyOnlyDays: string[];
}

export interface HistogramData {
  title: string;
  labels: string[];
  counts: number[];
  unit: string;
}

export interface HourHeatmapData {
  days: string[];
  hours: number[];
  cells: Array<[number, number, number]>;
  maxMinutes: number;
}

export interface EstimateAccuracyItem {
  id: string;
  label: string;
  estimatedMin: number;
  actualMin: number;
  variancePct: number;
}

export interface EstimateAccuracyData {
  items: EstimateAccuracyItem[];
  overallVariancePct: number;
}

export interface MonthCalendarData {
  month: string;
  cells: Array<[string, number]>;
  maxMinutes: number;
}

export interface ActivityLogEntry {
  dayKey: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  taskId: string;
  projectId: string;
  sessionKey: string;
  title: string;
  parentTitle?: string;
  hasNotes: boolean;
  isNonWork?: boolean;
  projectName: string;
  projectColor: string;
  kind: 'work' | 'break' | 'idle' | 'live';
}

export interface FocusTrendData {
  labels: string[];
  deepWorkPct: number[];
  avgSessionMin: number[];
  switchesPerHr: number[];
}

export interface TopTaskItem {
  id: string;
  label: string;
  color: string;
  totalMin: number;
  pctOfTotal: number;
  sessionCount: number;
  avgSessionMin: number;
}

export interface TopTasksData {
  items: TopTaskItem[];
  totalMin: number;
}

export interface FatigueCurveData {
  hours: number[];
  avgSessionMinByHour: Array<number | null>;
  sessionCountByHour: number[];
  avgBreakAfterDeepMin: number | null;
  avgBreakAfterShallowMin: number | null;
}

export interface FocusRatioData {
  deepWorkMin: number;
  shallowWorkMin: number;
  breakMin: number;
  idleMin: number;
}

export interface WorkdayDriftData {
  labels: string[];
  startMin: number[];
  endMin: number[];
  spanMin: number[];
  startRefMin: number | null;
  endRefMin: number | null;
  startRefLabel: string;
  endRefLabel: string;
}

export interface WeeklyTrendPoint {
  startDay: string;
  endDay: string;
  label: string;
  totalMin: number;
  isSelected: boolean;
}

export interface WeeklyTrendData {
  weeks: WeeklyTrendPoint[];
  avgWeeklyMin: number;
  weeklyGoalMin: number;
}

export interface YearOverviewData {
  year: string;
  months: string[];
  monthTotalsMin: number[];
  calendarCells: Array<[string, number]>;
  maxDayMin: number;
}

export interface HabitAnalyticsItem {
  id: string;
  title: string;
  type: string;
  isStopwatch: boolean;
  isEnabled: boolean;
  activeDays: number;
  totalValue: number;
  currentStreak: number;
  bestStreak: number;
  avgFocusOnActiveMin: number | null;
  avgFocusOnInactiveMin: number | null;
  focusDeltaMin: number | null;
  values: number[];
}

export interface HabitTrendBucket {
  label: string;
  activeEntries: number;
  totalValue: number;
}

export interface HabitAnalyticsData {
  period: RangePeriod;
  days: string[];
  items: HabitAnalyticsItem[];
  calendarCells: Array<[string, number]>;
  maxDayValue: number;
  trendBuckets: HabitTrendBucket[];
  trendKind: 'week' | 'month' | 'none';
}

export interface CalloutItem {
  level: 'info' | 'success' | 'warning';
  text: string;
}

export interface PeriodComparisonData {
  currentWorkSec: number;
  previousWorkSec: number;
  workDeltaPct: number | null;
  currentBreakSec: number;
  previousBreakSec: number;
  currentAvgDailyMin: number;
  previousAvgDailyMin: number;
  activeDays: number;
  totalDays: number;
  onlyActiveDaysUsed: boolean;
  minActiveDayMinutes: number;
  isPaced?: boolean;
  pacedDays?: number;
}

export interface WorkdaySpanData {
  avgStartMin: number | null;
  avgEndMin: number | null;
  avgSpanMin: number | null;
  startStdDevMin: number | null;
  consistencyScore: number | null;
  eveningSpilloverSec: number;
  daysSampled: number;
}

export interface AnalyticsResult {
  rangeDays: string[];
  previousRangeDays: string[];
  hasDailyOnlyDays: boolean;
  dailyOnlyDayCount: number;
  hasSessionData: boolean;
  totals: {
    workSec: number;
    breakSec: number;
    breakCount: number;
    avgBreakSec: number;
    sessionCount: number;
    avgSessionSec: number;
    avgDailyMin: number;
    activeDays: number;
    totalDays: number;
    daysOnTarget: number;
    periodGoalMin: number;
  };
  insights: {
    taskSwitches: number;
    projectSwitches: number;
    switchesPerHour: number;
    longestSessionSec: number;
    deepWorkSec: number;
    deepWorkPct: number;
    callouts: CalloutItem[];
    periodComparison: PeriodComparisonData;
    workdaySpan: WorkdaySpanData;
    completedTasksCount: number;
  };
  charts: {
    gantt: GanttData;
    dailyBars: DailyBarsData;
    sessionHistogram: HistogramData;
    breakHistogram: HistogramData;
    hourHeatmap: HourHeatmapData;
    estimateAccuracy: EstimateAccuracyData;
    monthCalendar: MonthCalendarData;
    focusTrend: FocusTrendData;
    topTasks: TopTasksData;
    fatigueCurve: FatigueCurveData;
    focusRatio: FocusRatioData;
    workdayDrift: WorkdayDriftData;
    yearOverview: YearOverviewData;
    weeklyTrend: WeeklyTrendData;
    habits: HabitAnalyticsData;
    velocity: VelocityData;
    tagTrend: TagTrendData;
    reschedule: RescheduleRecurringData;
    goalHistory: GoalHistoryData;
    deviceBreakdown: DeviceBreakdownData;
    planAdherence: PlanAdherenceData;
  };
  activityLog: ActivityLogEntry[];
}

export interface DerivedBreak {
  startSec: number;
  durationSec: number;
  dayKey: string;
  explicit: boolean;
  sessionKey?: string;
}
