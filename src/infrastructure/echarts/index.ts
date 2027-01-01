import type { ChartAdapter, ChartTheme, GanttSegment } from '../../domain/interfaces';
import {
  ChartRenderOptions,
  createManagedChart,
  DEFAULT_RENDER_OPTIONS,
  echarts,
  readThemeFromCss,
  serializeChartTheme,
} from './chartCore';
import { buildCalendarHeatmapOption } from './calendarCharts';
import {
  buildDailyBarsOption,
  buildWeeklyTrendOption,
  buildWorkdayDriftOption,
  buildYearMonthlyBarsOption,
} from './dailyAndWeeklyCharts';
import { buildGanttOption } from './ganttChart';
import {
  buildBreakdownDonutOption,
  buildEstimateAccuracyOption,
  buildFatigueCurveOption,
  buildFocusRatioOption,
  buildFocusTrendOption,
  buildHistogramOption,
  buildHourHeatmapOption,
  buildTopTasksOption,
} from './insightCharts';
import {
  buildDeviceBreakdownOption,
  buildGoalHistoryOption,
  buildHabitsOption,
  buildHabitsTrendOption,
  buildPlanAdherenceOption,
  buildRescheduleOption,
  buildTagTrendOption,
  buildVelocityOption,
} from './habitsAndTelemetryCharts';

export { readThemeFromCss, serializeChartTheme, type ChartRenderOptions };

export function createEChartsAdapter(
  getIdleHoverRefreshMs: () => number = () => 180_000,
  getRenderOptions: () => ChartRenderOptions = () => DEFAULT_RENDER_OPTIONS,
): ChartAdapter {
  const mount = <T>(
    el: HTMLElement,
    data: T,
    theme: ChartTheme,
    buildOption: (data: T, theme: ChartTheme) => echarts.EChartsCoreOption,
    onClick?: (params: unknown, data: T) => void,
    onZrClick?: (instance: echarts.ECharts, data: T, offsetX: number, offsetY: number) => void,
    selectKey?: (data: T) => unknown,
  ) =>
    createManagedChart(
      el,
      data,
      theme,
      buildOption,
      getIdleHoverRefreshMs,
      getRenderOptions,
      onClick,
      onZrClick,
      selectKey,
    );

  return {
    mountGantt: (el, data, theme, onSegmentClick, onEmptySlotClick) =>
      mount(
        el,
        data,
        theme,
        buildGanttOption,
        onSegmentClick
          ? (params: unknown) => {
              const p = params as { data?: { seg?: GanttSegment }; event?: { event?: MouseEvent } };
              const seg = p?.data?.seg;
              if (seg) onSegmentClick(seg, p?.event?.event);
            }
          : undefined,
        onEmptySlotClick
          ? (instance, curData, offsetX, offsetY) => {
              if (!instance.containPixel('grid', [offsetX, offsetY])) return;
              const pt = instance.convertFromPixel('grid', [offsetX, offsetY]);
              if (!Array.isArray(pt)) return;
              const clickedMin = Number(pt[0]);
              const yIdx = Math.round(Number(pt[1]));
              const rowIndex = curData.rows.length - 1 - yIdx;
              if (
                !Number.isInteger(rowIndex) ||
                rowIndex < 0 ||
                rowIndex >= curData.rows.length ||
                !Number.isFinite(clickedMin)
              ) {
                return;
              }
              const dayKey = curData.rows[rowIndex];
              if (dayKey) onEmptySlotClick(dayKey, clickedMin);
            }
          : undefined,
      ),
    mountDailyBars: (el, data, theme) => mount(el, data, theme, buildDailyBarsOption),
    mountHistogram: (el, data, theme) =>
      mount(el, data, theme, (d, t) => buildHistogramOption(d, t, d.unit === 'breaks' ? t.success : t.primary)),
    mountHourHeatmap: (el, data, theme) => mount(el, data, theme, buildHourHeatmapOption),
    mountEstimateAccuracy: (el, data, theme) => mount(el, data, theme, buildEstimateAccuracyOption),
    mountMonthCalendar: (el, data, theme) =>
      mount(el, data, theme, (d, t) => buildCalendarHeatmapOption(d.month, d.cells, d.maxMinutes, 32, false, t)),
    mountFocusTrend: (el, data, theme) => mount(el, data, theme, buildFocusTrendOption),
    mountTopTasks: (el, data, theme) => mount(el, data, theme, buildTopTasksOption),
    mountFatigueCurve: (el, data, theme) => mount(el, data, theme, buildFatigueCurveOption),
    mountFocusRatio: (el, data, theme) => mount(el, data, theme, buildFocusRatioOption),
    mountWorkdayDrift: (el, data, theme) => mount(el, data, theme, buildWorkdayDriftOption),
    mountYearMonthlyBars: (el, data, theme) =>
      mount(
        el,
        data,
        theme,
        buildYearMonthlyBarsOption,
        undefined,
        undefined,
        (d) => ({ year: d.year, months: d.months, monthTotalsMin: d.monthTotalsMin }),
      ),
    mountYearCalendar: (el, data, theme) =>
      mount(
        el,
        data,
        theme,
        (d, t) => buildCalendarHeatmapOption(d.year, d.calendarCells, d.maxDayMin, 16, true, t),
        undefined,
        undefined,
        (d) => ({ year: d.year, calendarCells: d.calendarCells, maxDayMin: d.maxDayMin }),
      ),
    mountWeeklyTrend: (el, data, theme) => mount(el, data, theme, buildWeeklyTrendOption),
    mountBreakdownDonut: (el, data, theme) =>
      mount(
        el,
        data,
        theme,
        buildBreakdownDonutOption,
        undefined,
        undefined,
        (d) => ({ top6: d.items.slice(0, 6), count: d.items.length, totalMin: d.totalMin }),
      ),
    mountHabits: (el, data, theme, onDayClick) =>
      mount(
        el,
        data,
        theme,
        buildHabitsOption,
        onDayClick
          ? (params: unknown, curData) => {
              const p = params as { seriesIndex?: number; dataIndex?: number };
              if (typeof p.seriesIndex !== 'number' || typeof p.dataIndex !== 'number') return;
              const habit = p.seriesIndex < 8 ? curData.items[p.seriesIndex] : undefined;
              const dayKey = curData.days[p.dataIndex];
              if (habit && dayKey) onDayClick(habit, dayKey);
            }
          : undefined,
        onDayClick
          ? (instance, curData, offsetX, offsetY) => {
              if (!instance.containPixel('grid', [offsetX, offsetY])) return;
              const pt = instance.convertFromPixel('grid', [offsetX, offsetY]);
              const idx = Array.isArray(pt) ? Math.round(Number(pt[0])) : -1;
              if (!Number.isInteger(idx) || idx < 0 || idx >= curData.days.length) return;
              const dayKey = curData.days[idx];
              const habit = curData.items.find((h) => h.isEnabled) ?? curData.items[0];
              if (habit && dayKey) onDayClick(habit, dayKey);
            }
          : undefined,
        (d) => ({
          period: d.period,
          days: d.days,
          items: d.items,
          calendarCells: d.calendarCells,
          maxDayValue: d.maxDayValue,
        }),
      ),
    mountHabitsYear: (el, data, theme, onDayClick) =>
      mount(
        el,
        data,
        theme,
        (d, t) =>
          buildCalendarHeatmapOption(
            d.days[0]?.slice(0, 4) || String(new Date().getFullYear()),
            d.calendarCells,
            d.maxDayValue,
            16,
            true,
            t,
            (v) => `${v} habit${v === 1 ? '' : 's'} active`,
          ),
        onDayClick
          ? (params: unknown, curData) => {
              const v = (params as { value?: [string, number] })?.value;
              const dayKey = Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '';
              const habit = curData.items.find((h) => h.isEnabled) ?? curData.items[0];
              if (habit && dayKey) onDayClick(habit, dayKey);
            }
          : undefined,
        undefined,
        (d) => ({ days0: d.days[0], calendarCells: d.calendarCells, maxDayValue: d.maxDayValue }),
      ),
    mountHabitsTrend: (el, data, theme) =>
      mount(
        el,
        data,
        theme,
        buildHabitsTrendOption,
        undefined,
        undefined,
        (d) => ({ trendBuckets: d.trendBuckets, trendKind: d.trendKind }),
      ),
    mountVelocity: (el, data, theme) => mount(el, data, theme, buildVelocityOption),
    mountTagTrend: (el, data, theme) => mount(el, data, theme, buildTagTrendOption),
    mountReschedule: (el, data, theme) => mount(el, data, theme, buildRescheduleOption),
    mountGoalHistory: (el, data, theme) => mount(el, data, theme, buildGoalHistoryOption),
    mountDeviceBreakdown: (el, data, theme) => mount(el, data, theme, buildDeviceBreakdownOption),
    mountPlanAdherence: (el, data, theme) => mount(el, data, theme, buildPlanAdherenceOption),
  };
}
