import type {
  ChartTheme,
  DailyBarsData,
  WeeklyTrendData,
  WorkdayDriftData,
  YearOverviewData,
} from '../../domain/interfaces';
import {
  formatClockFromMinutes,
  formatDisplayDate,
  formatDisplayMonth,
  formatDurationMinutes,
  formatShortDate,
} from '../../domain/time';
import { baseTooltip, echarts, escapeHtml } from './chartCore';

export function buildDailyBarsOption(data: DailyBarsData, theme: ChartTheme): echarts.EChartsCoreOption {
  const showZoom = data.days.length > 10;
  let dailyOnlySet: Set<string> | null = null;
  const goalMin = Number.isFinite(data.goalMinutes) ? data.goalMinutes : 0;
  const series: echarts.EChartsCoreOption[] = data.series.map((s) => ({
    name: s.name,
    type: 'bar',
    stack: 'total',
    barMaxWidth: 26,
    data: s.valuesMin,
    itemStyle: { color: s.color },
    emphasis: { focus: 'series' },
  }));

  if (series.length === 0) {
    series.push({ name: 'Tracked', type: 'bar', barMaxWidth: 26, data: data.days.map(() => 0), itemStyle: { color: theme.primary } });
  }

  series[0] = {
    ...series[0],
    markLine: {
      symbol: ['none', 'none'],
      silent: true,
      lineStyle: { color: theme.warning, type: 'dashed', width: 1.5 },
      label: { color: theme.warning, formatter: `Goal ${formatDurationMinutes(goalMin)}`, position: 'insideEndTop' },
      data: [{ yAxis: goalMin }],
    },
  };

  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex?: number; axisValue?: string; seriesName?: string; value?: number; color?: string }>) => {
        if (!Array.isArray(params) || params.length === 0) return '';
        const idx = params[0].dataIndex ?? 0;
        const fullDay = data.days[idx] || params[0].axisValue || '';
        let total = 0;
        const lines: string[] = [];
        for (let i = 0; i < params.length; i++) {
          const p = params[i];
          const val = Number(p.value) || 0;
          total += val;
          if (val > 0) {
            lines.push(
              `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${escapeHtml(String(p.color || ''))};margin-right:6px;"></span>` +
              `${escapeHtml(p.seriesName || '')}: ${formatDurationMinutes(val)}`,
            );
          }
        }
        let dailyNote = '';
        if (data.dailyOnlyDays.length > 0) {
          if (dailyOnlySet === null) dailyOnlySet = new Set(data.dailyOnlyDays);
          if (dailyOnlySet.has(fullDay)) dailyNote = '<br/><em style="opacity:0.75">Daily total only</em>';
        }
        return `<strong>${escapeHtml(formatDisplayDate(fullDay))}</strong> · ${formatDurationMinutes(total)}${lines.length ? '<br/>' + lines.join('<br/>') : ''}${dailyNote}`;
      },
    },
    legend: { type: 'scroll', bottom: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: theme.textMuted, fontSize: 11 } },
    grid: { top: 20, right: 20, bottom: showZoom ? 72 : 48, left: 48 },
    xAxis: { type: 'category', data: data.days.map(formatShortDate), axisLabel: { color: theme.textMuted }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', axisLabel: { color: theme.textMuted, formatter: (v: number) => formatDurationMinutes(v) }, splitLine: { lineStyle: { color: theme.divider } } },
    dataZoom: showZoom
      ? [
          { type: 'inside', xAxisIndex: 0, zoomOnMouseWheel: 'shift' },
          { type: 'slider', xAxisIndex: 0, height: 18, bottom: 26, borderColor: theme.divider, textStyle: { color: theme.textMuted } },
        ]
      : undefined,
    series,
  };
}

export function buildWorkdayDriftOption(data: WorkdayDriftData, theme: ChartTheme): echarts.EChartsCoreOption {
  const markLines: Array<Record<string, unknown>> = [];
  const hasStartRef = data.startRefMin !== null && Number.isFinite(data.startRefMin);
  const hasEndRef = data.endRefMin !== null && Number.isFinite(data.endRefMin);
  if (hasStartRef) {
    markLines.push({
      yAxis: data.startRefMin,
      lineStyle: { color: theme.success, type: 'dashed', width: 1.5 },
      label: {
        color: theme.success,
        formatter: `${data.startRefLabel} ${formatClockFromMinutes(data.startRefMin!)}`,
        position: 'insideEndTop',
        fontSize: 10,
      },
    });
  }
  if (hasEndRef) {
    markLines.push({
      yAxis: data.endRefMin,
      lineStyle: { color: theme.warning, type: 'dashed', width: 1.5 },
      label: {
        color: theme.warning,
        formatter: `${data.endRefLabel} ${formatClockFromMinutes(data.endRefMin!)}`,
        position: 'insideEndBottom',
        fontSize: 10,
      },
    });
  }

  let minStart = Infinity;
  let maxEnd = -Infinity;
  for (let i = 0; i < data.startMin.length; i++) {
    const s = data.startMin[i];
    if (Number.isFinite(s) && s < minStart) minStart = s;
  }
  for (let i = 0; i < data.endMin.length; i++) {
    const e = data.endMin[i];
    if (Number.isFinite(e) && e > maxEnd) maxEnd = e;
  }
  if (hasStartRef && data.startRefMin! < minStart) minStart = data.startRefMin!;
  if (hasEndRef && data.endRefMin! > maxEnd) maxEnd = data.endRefMin!;
  const hasBounds = minStart !== Infinity && maxEnd !== -Infinity;
  const yMin = hasBounds ? Math.max(0, Math.floor((minStart - 45) / 60) * 60) : 8 * 60;
  const yMax = hasBounds ? Math.ceil((maxEnd + 45) / 60) * 60 : 18 * 60;
  const rangeSpan = Math.max(60, yMax - yMin);
  const interval = rangeSpan <= 240 ? 30 : rangeSpan <= 480 ? 60 : 120;

  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex?: number }>) => {
        const idx = params[0]?.dataIndex;
        if (typeof idx !== 'number') return '';
        const label = data.labels[idx] || '';
        const rawS = data.startMin[idx];
        const rawE = data.endMin[idx];
        const s = Number.isFinite(rawS) ? rawS : 0;
        const e = Number.isFinite(rawE) ? rawE : s;
        return `<strong>${escapeHtml(label)}</strong><br/>${formatClockFromMinutes(s)} – ${formatClockFromMinutes(e)} (${formatDurationMinutes(Math.max(0, e - s))})`;
      },
    },
    grid: { top: 20, right: 20, bottom: 28, left: 52 },
    xAxis: { type: 'category', data: data.labels, axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: {
      type: 'value',
      inverse: true,
      min: yMin,
      max: Math.max(yMin + 60, yMax),
      interval,
      axisLabel: { color: theme.textMuted, formatter: (v: number) => formatClockFromMinutes(v) },
      splitLine: { lineStyle: { color: theme.divider } },
    },
    series: [
      { name: 'Offset', type: 'bar', stack: 'span', barMaxWidth: 28, silent: true, itemStyle: { color: 'transparent' }, data: data.startMin },
      {
        name: 'Workday Span',
        type: 'bar',
        stack: 'span',
        barMaxWidth: 28,
        barMinHeight: 3,
        itemStyle: { color: theme.primary, borderRadius: 6 },
        data: data.spanMin,
        markLine: markLines.length > 0 ? { symbol: ['none', 'none'], silent: true, data: markLines } : undefined,
      },
    ],
  };
}

export function buildYearMonthlyBarsOption(data: YearOverviewData, theme: ChartTheme): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex?: number; name?: string; value?: number }>) => {
        const p = params[0];
        if (!p) return '';
        const monthKey = data.months[p.dataIndex ?? -1] || p.name || '';
        return `<strong>${escapeHtml(formatDisplayMonth(monthKey))}</strong><br/>${formatDurationMinutes(Number(p.value) || 0)}`;
      },
    },
    grid: { top: 20, right: 18, bottom: 28, left: 48 },
    xAxis: { type: 'category', data: data.months.map((m) => m.slice(5)), axisLabel: { color: theme.textMuted }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', axisLabel: { color: theme.textMuted, formatter: (v: number) => formatDurationMinutes(v) }, splitLine: { lineStyle: { color: theme.divider } } },
    series: [{ type: 'bar', data: data.monthTotalsMin, itemStyle: { color: theme.primary, borderRadius: [4, 4, 0, 0] } }],
  };
}

export function buildWeeklyTrendOption(data: WeeklyTrendData, theme: ChartTheme): echarts.EChartsCoreOption {
  const mutedBar = theme.isDark ? '#78756e' : '#94a3b8';
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex?: number }>) => {
        const idx = params[0]?.dataIndex;
        const w = typeof idx === 'number' ? data.weeks[idx] : undefined;
        if (!w) return '';
        return `<strong>${escapeHtml(formatDisplayDate(w.startDay))} – ${escapeHtml(formatDisplayDate(w.endDay))}</strong><br/>${formatDurationMinutes(w.totalMin)}`;
      },
    },
    grid: { top: 28, right: 20, bottom: 28, left: 48 },
    xAxis: {
      type: 'category',
      data: data.weeks.map((w) => w.label),
      axisLabel: { color: theme.textMuted, fontSize: 11 },
      axisLine: { lineStyle: { color: theme.divider } },
    },
    yAxis: {
      type: 'value',
      axisLabel: { color: theme.textMuted, formatter: (v: number) => formatDurationMinutes(v) },
      splitLine: { lineStyle: { color: theme.divider } },
    },
    series: [
      {
        type: 'bar',
        barMaxWidth: 22,
        data: data.weeks.map((w) => ({
          value: w.totalMin,
          itemStyle: { color: w.isSelected ? theme.primary : mutedBar, borderRadius: [5, 5, 0, 0] },
          label:
            w.isSelected && w.totalMin > 0
              ? { show: true, position: 'top', color: theme.text, fontSize: 11, fontWeight: 600, formatter: () => formatDurationMinutes(w.totalMin) }
              : { show: false },
        })),
        markLine: Number.isFinite(data.weeklyGoalMin)
          ? {
              symbol: ['none', 'none'],
              silent: true,
              lineStyle: { color: theme.textMuted, type: 'dashed', width: 1 },
              label: { show: false },
              data: [{ yAxis: data.weeklyGoalMin }],
            }
          : undefined,
      },
    ],
  };
}
