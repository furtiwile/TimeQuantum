import type { HabitRecord, RangePeriod, ViewTab, VisualToggles } from './types';

export interface VelocityData {
  days: string[];
  completedCounts: number[];
  accuracyPctByDay: Array<number | null>;
  totalCompleted: number;
  avgCycleHours: number | null;
}

export interface TagTrendSeries {
  id: string;
  name: string;
  color: string;
  valuesMin: number[];
}

export interface TagTrendData {
  days: string[];
  series: TagTrendSeries[];
}

export interface RescheduleRecurringItem {
  repeatCfgId: string;
  title: string;
  done: number;
  skipped: number;
  missed: number;
}

export interface RescheduleRecurringData {
  totalReschedules: number;
  doneCount: number;
  skippedCount: number;
  missedCount: number;
  recurringItems: RescheduleRecurringItem[];
  rescheduleByDay: { days: string[]; counts: number[] };
}

export interface GoalHistoryData {
  days: string[];
  actualMin: number[];
  goalMin: number[];
  hitCount: number;
  currentStreak: number;
  bestStreak: number;
}

export interface DeviceBreakdownItem {
  deviceId: string;
  label: string;
  workMin: number;
  color: string;
}

export interface DeviceBreakdownData {
  items: DeviceBreakdownItem[];
  totalMin: number;
}

export interface PlanAdherenceData {
  days: string[];
  plannedCounts: number[];
  completedPlannedCounts: number[];
  unplannedCompletedCounts: number[];
  adherencePct: number | null;
}

// ---------------------------------------------------------------------------
// Segregated infrastructure ports (Interface Segregation Principle)
// ---------------------------------------------------------------------------

export interface SyncedStoragePort {
  persistDataSynced(dataStr: string, key?: string): Promise<void>;
  loadSyncedData(key?: string): Promise<string | null>;
}

export interface KeyDiscoveryPort {
  listSyncedDataKeys?(prefix?: string): Promise<string[]>;
}

export interface SecretStorePort {
  getSecret?(key: string): Promise<string | null>;
  setSecret?(key: string, value: string): Promise<void>;
}

export interface FileDownloadPort {
  download(filename: string, content: string, mimeType: string): Promise<void>;
}

export interface LoggerPort {
  warn(message: string, detail?: unknown): void;
}

export type DeviceStoragePort = SyncedStoragePort & KeyDiscoveryPort & SecretStorePort;

// ---------------------------------------------------------------------------
// Analytics input & output contracts
// ---------------------------------------------------------------------------

export interface TaskLike {
  id: string;
  title: string;
  notes?: string;
  parentId?: string | null;
  projectId?: string | null;
  tagIds?: string[];
  subTaskIds?: string[];
  timeEstimate?: number;
  timeSpent?: number;
  timeSpentOnDay?: Record<string, number>;
  isDone?: boolean;
  doneOn?: number | null;
  repeatCfgId?: string | null;
}

export interface ProjectLike {
  id: string;
  title: string;
  theme?: { primary?: string };
  workStart?: Record<string, number>;
  workEnd?: Record<string, number>;
  breakTime?: Record<string, number>;
  breakNr?: Record<string, number>;
}

export interface TagLike {
  id: string;
  title: string;
  color?: string | null;
}

export interface SpDataInput {
  tasks: TaskLike[];
  archivedTasks: TaskLike[];
  projects: ProjectLike[];
  tags: TagLike[];
  simpleCounters?: Record<string, HabitRecord>;
  workContextWorkStart?: Record<string, number>;
  workContextWorkEnd?: Record<string, number>;
  workContextBreakTime?: Record<string, number>;
  workContextBreakNr?: Record<string, number>;
}

export interface AnalyticsQuery {
  tab: ViewTab;
  period?: RangePeriod;
  anchorDay: string;
  groupBy: 'project' | 'tag' | 'task';
  selectedProjectId: string;
  selectedTagId: string;
  startOfNextDayDiffMs: number;
  nowMs: number;
  toggles?: Partial<VisualToggles>;
}

export interface GanttSegment {
  dayKey: string;
  rowIndex: number;
  startMin: number;
  endMin: number;
  durationSec: number;
  kind: 'work' | 'break' | 'idle' | 'live';
  label: string;
  parentTitle?: string;
  hasNotes?: boolean;
  projectId: string;
  color: string;
  taskId: string;
}

export interface GanttData {
  rows: string[];
  segments: GanttSegment[];
  minMinute: number;
  maxMinute: number;
  isLive: boolean;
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
}

// ---------------------------------------------------------------------------
// Charting port (Dependency Inversion Principle)
// ---------------------------------------------------------------------------

export interface ChartTheme {
  isDark: boolean;
  bg: string;
  cardBg: string;
  text: string;
  textMuted: string;
  divider: string;
  primary: string;
  success: string;
  warning: string;
  danger: string;
  fontFamily: string;
}

export interface ChartHandle<T = unknown> {
  update(data: T, theme: ChartTheme): void;
  resize(): void;
  dispose(): void;
}

export interface ChartAdapter {
  mountGantt(
    el: HTMLElement,
    data: GanttData,
    theme: ChartTheme,
    onSegmentClick?: (seg: GanttSegment) => void,
  ): ChartHandle<GanttData>;
  mountDailyBars(el: HTMLElement, data: DailyBarsData, theme: ChartTheme): ChartHandle<DailyBarsData>;
  mountHistogram(el: HTMLElement, data: HistogramData, theme: ChartTheme): ChartHandle<HistogramData>;
  mountHourHeatmap(el: HTMLElement, data: HourHeatmapData, theme: ChartTheme): ChartHandle<HourHeatmapData>;
  mountEstimateAccuracy(el: HTMLElement, data: EstimateAccuracyData, theme: ChartTheme): ChartHandle<EstimateAccuracyData>;
  mountMonthCalendar(el: HTMLElement, data: MonthCalendarData, theme: ChartTheme): ChartHandle<MonthCalendarData>;
  mountFocusTrend(el: HTMLElement, data: FocusTrendData, theme: ChartTheme): ChartHandle<FocusTrendData>;
  mountTopTasks(el: HTMLElement, data: TopTasksData, theme: ChartTheme): ChartHandle<TopTasksData>;
  mountFatigueCurve(el: HTMLElement, data: FatigueCurveData, theme: ChartTheme): ChartHandle<FatigueCurveData>;
  mountFocusRatio(el: HTMLElement, data: FocusRatioData, theme: ChartTheme): ChartHandle<FocusRatioData>;
  mountWorkdayDrift(el: HTMLElement, data: WorkdayDriftData, theme: ChartTheme): ChartHandle<WorkdayDriftData>;
  mountYearMonthlyBars(el: HTMLElement, data: YearOverviewData, theme: ChartTheme): ChartHandle<YearOverviewData>;
  mountYearCalendar(el: HTMLElement, data: YearOverviewData, theme: ChartTheme): ChartHandle<YearOverviewData>;
  mountWeeklyTrend(el: HTMLElement, data: WeeklyTrendData, theme: ChartTheme): ChartHandle<WeeklyTrendData>;
  mountBreakdownDonut(el: HTMLElement, data: TopTasksData, theme: ChartTheme): ChartHandle<TopTasksData>;
  mountHabits(
    el: HTMLElement,
    data: HabitAnalyticsData,
    theme: ChartTheme,
    onDayClick?: (habit: HabitAnalyticsItem, dayKey: string) => void,
  ): ChartHandle<HabitAnalyticsData>;
  mountHabitsYear(
    el: HTMLElement,
    data: HabitAnalyticsData,
    theme: ChartTheme,
    onDayClick?: (habit: HabitAnalyticsItem, dayKey: string) => void,
  ): ChartHandle<HabitAnalyticsData>;
  mountHabitsTrend(
    el: HTMLElement,
    data: HabitAnalyticsData,
    theme: ChartTheme,
  ): ChartHandle<HabitAnalyticsData>;
  mountVelocity(el: HTMLElement, data: VelocityData, theme: ChartTheme): ChartHandle<VelocityData>;
  mountTagTrend(el: HTMLElement, data: TagTrendData, theme: ChartTheme): ChartHandle<TagTrendData>;
  mountReschedule(el: HTMLElement, data: RescheduleRecurringData, theme: ChartTheme): ChartHandle<RescheduleRecurringData>;
  mountGoalHistory(el: HTMLElement, data: GoalHistoryData, theme: ChartTheme): ChartHandle<GoalHistoryData>;
  mountDeviceBreakdown(el: HTMLElement, data: DeviceBreakdownData, theme: ChartTheme): ChartHandle<DeviceBreakdownData>;
  mountPlanAdherence(el: HTMLElement, data: PlanAdherenceData, theme: ChartTheme): ChartHandle<PlanAdherenceData>;
}
