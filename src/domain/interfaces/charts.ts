import type {
  DailyBarsData,
  EstimateAccuracyData,
  FatigueCurveData,
  FocusRatioData,
  FocusTrendData,
  GanttData,
  GanttSegment,
  HabitAnalyticsData,
  HabitAnalyticsItem,
  HistogramData,
  HourHeatmapData,
  MonthCalendarData,
  TopTasksData,
  WeeklyTrendData,
  WorkdayDriftData,
  YearOverviewData,
} from './analytics';
import type {
  DeviceBreakdownData,
  GoalHistoryData,
  PlanAdherenceData,
  RescheduleRecurringData,
  TagTrendData,
  VelocityData,
} from './telemetry';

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

export type ThemeProvider = () => ChartTheme;

export interface ChartHandle<T = unknown> {
  update(data: T, theme: ChartTheme): void;
  resize(): void;
  dispose(): void;
}

export interface TimelineChartAdapter {
  mountGantt(
    el: HTMLElement,
    data: GanttData,
    theme: ChartTheme,
    onSegmentClick?: (seg: GanttSegment, nativeEvent?: MouseEvent) => void,
    onEmptySlotClick?: (dayKey: string, clickedMin: number) => void,
  ): ChartHandle<GanttData>;
  mountDailyBars(el: HTMLElement, data: DailyBarsData, theme: ChartTheme): ChartHandle<DailyBarsData>;
  mountHistogram(el: HTMLElement, data: HistogramData, theme: ChartTheme): ChartHandle<HistogramData>;
  mountHourHeatmap(el: HTMLElement, data: HourHeatmapData, theme: ChartTheme): ChartHandle<HourHeatmapData>;
  mountMonthCalendar(el: HTMLElement, data: MonthCalendarData, theme: ChartTheme): ChartHandle<MonthCalendarData>;
  mountYearMonthlyBars(el: HTMLElement, data: YearOverviewData, theme: ChartTheme): ChartHandle<YearOverviewData>;
  mountYearCalendar(el: HTMLElement, data: YearOverviewData, theme: ChartTheme): ChartHandle<YearOverviewData>;
  mountWeeklyTrend(el: HTMLElement, data: WeeklyTrendData, theme: ChartTheme): ChartHandle<WeeklyTrendData>;
}

export interface FocusChartAdapter {
  mountEstimateAccuracy(el: HTMLElement, data: EstimateAccuracyData, theme: ChartTheme): ChartHandle<EstimateAccuracyData>;
  mountFocusTrend(el: HTMLElement, data: FocusTrendData, theme: ChartTheme): ChartHandle<FocusTrendData>;
  mountTopTasks(el: HTMLElement, data: TopTasksData, theme: ChartTheme): ChartHandle<TopTasksData>;
  mountFatigueCurve(el: HTMLElement, data: FatigueCurveData, theme: ChartTheme): ChartHandle<FatigueCurveData>;
  mountFocusRatio(el: HTMLElement, data: FocusRatioData, theme: ChartTheme): ChartHandle<FocusRatioData>;
  mountWorkdayDrift(el: HTMLElement, data: WorkdayDriftData, theme: ChartTheme): ChartHandle<WorkdayDriftData>;
  mountBreakdownDonut(el: HTMLElement, data: TopTasksData, theme: ChartTheme): ChartHandle<TopTasksData>;
}

export interface HabitChartAdapter {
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
}

export interface TelemetryChartAdapter {
  mountVelocity(el: HTMLElement, data: VelocityData, theme: ChartTheme): ChartHandle<VelocityData>;
  mountTagTrend(el: HTMLElement, data: TagTrendData, theme: ChartTheme): ChartHandle<TagTrendData>;
  mountReschedule(el: HTMLElement, data: RescheduleRecurringData, theme: ChartTheme): ChartHandle<RescheduleRecurringData>;
  mountGoalHistory(el: HTMLElement, data: GoalHistoryData, theme: ChartTheme): ChartHandle<GoalHistoryData>;
  mountDeviceBreakdown(el: HTMLElement, data: DeviceBreakdownData, theme: ChartTheme): ChartHandle<DeviceBreakdownData>;
  mountPlanAdherence(el: HTMLElement, data: PlanAdherenceData, theme: ChartTheme): ChartHandle<PlanAdherenceData>;
}

export interface ChartAdapter
  extends TimelineChartAdapter,
    FocusChartAdapter,
    HabitChartAdapter,
    TelemetryChartAdapter {}
