import type { ChartTheme } from '../../domain/interfaces';
import { formatDisplayDate, formatDurationMinutes } from '../../domain/time';
import { baseTooltip, echarts, escapeHtml } from './chartCore';

/** Builds an ECharts calendar heatmap option shared by monthly, yearly, and habits calendars. */
export function buildCalendarHeatmapOption(
  range: string,
  cells: Array<[string, number]>,
  maxVal: number,
  cellHeight: number,
  showMonthLabel: boolean,
  theme: ChartTheme,
  formatValue: (v: number) => string = (v) => `${formatDurationMinutes(v)} tracked`,
): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      formatter: (params: { value?: [string, number] }) => {
        const v = params.value;
        return v ? `<strong>${escapeHtml(formatDisplayDate(v[0]))}</strong><br/>${escapeHtml(formatValue(v[1]))}` : '';
      },
    },
    visualMap: {
      min: 0,
      max: Number.isFinite(maxVal) ? Math.max(1, maxVal) : 1,
      orient: 'horizontal',
      left: 'center',
      bottom: 4,
      textStyle: { color: theme.textMuted, fontSize: 10 },
      inRange: { color: theme.isDark ? ['#1e293b', '#065f46', '#10b981', '#34d399'] : ['#f1f5f9', '#bbf7d0', '#34d399', '#059669'] },
    },
    calendar: {
      top: 26,
      left: 34,
      right: 16,
      bottom: 44,
      range,
      cellSize: ['auto', showMonthLabel ? cellHeight : 24],
      yearLabel: { show: false },
      monthLabel: { show: showMonthLabel, color: theme.textMuted, fontSize: 10 },
      dayLabel: { color: theme.textMuted, firstDay: 1, fontSize: 10 },
      splitLine: { show: false },
      itemStyle: { borderColor: theme.cardBg, borderWidth: showMonthLabel ? 2 : 3, color: theme.isDark ? '#1e293b' : '#f1f5f9' },
    },
    series: [{ type: 'heatmap', coordinateSystem: 'calendar', data: cells }],
  };
}
