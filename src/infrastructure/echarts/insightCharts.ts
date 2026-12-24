import type {
  ChartTheme,
  EstimateAccuracyData,
  FatigueCurveData,
  FocusRatioData,
  FocusTrendData,
  HistogramData,
  HourHeatmapData,
  TopTasksData,
  WeeklyTrendData,
} from '../../domain/interfaces';
import { formatDisplayDate, formatDurationMinutes, formatShortDate } from '../../domain/time';
import { baseTooltip, buildDonutOption, DonutSlice, echarts, escapeHtml } from './chartCore';

export function buildHistogramOption(data: HistogramData, theme: ChartTheme, color: string): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ name?: string; value?: number }>) => {
        const p = params[0];
        return p ? `<strong>${escapeHtml(p.name || '')}</strong><br/>${p.value || 0} ${data.unit}` : '';
      },
    },
    grid: { top: 18, right: 16, bottom: 28, left: 38 },
    xAxis: { type: 'category', data: data.labels, axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', minInterval: 1, axisLabel: { color: theme.textMuted }, splitLine: { lineStyle: { color: theme.divider } } },
    series: [{ type: 'bar', data: data.counts, itemStyle: { color, borderRadius: [4, 4, 0, 0] } }],
  };
}

export function buildHourHeatmapOption(data: HourHeatmapData, theme: ChartTheme): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      formatter: (params: { value?: [number, number, number] }) => {
        const v = params.value;
        if (!v) return '';
        return `<strong>${escapeHtml(data.days[v[1]] || '')} ${String(v[0]).padStart(2, '0')}:00</strong><br/>${formatDurationMinutes(v[2])} focused`;
      },
    },
    grid: { top: 12, right: 16, bottom: 48, left: 64 },
    xAxis: { type: 'category', data: data.hours.map((h) => String(h).padStart(2, '0')), axisLabel: { color: theme.textMuted, fontSize: 10 }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'category', data: data.days.map((d) => (d.includes('-') ? formatShortDate(d) : d)), axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    visualMap: {
      min: 0,
      max: data.maxMinutes,
      orient: 'horizontal',
      left: 'center',
      bottom: 4,
      itemWidth: 10,
      itemHeight: 120,
      textStyle: { color: theme.textMuted, fontSize: 10 },
      inRange: { color: theme.isDark ? ['#1e293b', '#1d4ed8', '#3b82f6', '#60a5fa'] : ['#f1f5f9', '#bfdbfe', '#60a5fa', '#2563eb'] },
    },
    series: [{ type: 'heatmap', data: data.cells, itemStyle: { borderRadius: 2, borderColor: theme.cardBg, borderWidth: 2 } }],
  };
}

export function buildEstimateAccuracyOption(data: EstimateAccuracyData, theme: ChartTheme): echarts.EChartsCoreOption {
  const labels = data.items.map((x) => (x.label.length > 18 ? `${x.label.slice(0, 17)}…` : x.label));
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex?: number }>) => {
        const item = data.items[params[0]?.dataIndex ?? 0];
        if (!item) return '';
        const sign = item.variancePct > 0 ? '+' : '';
        return `<strong>${escapeHtml(item.label)}</strong><br/>Estimated: ${formatDurationMinutes(item.estimatedMin)}<br/>Actual: ${formatDurationMinutes(item.actualMin)}<br/>Variance: ${sign}${item.variancePct}%`;
      },
    },
    legend: { top: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: theme.textMuted, fontSize: 11 } },
    grid: { top: 32, right: 18, bottom: 32, left: 110 },
    xAxis: { type: 'value', axisLabel: { color: theme.textMuted, formatter: (v: number) => formatDurationMinutes(v) }, splitLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'category', data: labels, axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    series: [
      { name: 'Estimated', type: 'bar', barMaxWidth: 14, data: data.items.map((x) => x.estimatedMin), itemStyle: { color: theme.isDark ? '#64748b' : '#94a3b8', borderRadius: [0, 4, 4, 0] } },
      { name: 'Actual', type: 'bar', barMaxWidth: 14, data: data.items.map((x) => x.actualMin), itemStyle: { color: theme.primary, borderRadius: [0, 4, 4, 0] } },
    ],
  };
}

export function buildFocusTrendOption(data: FocusTrendData, theme: ChartTheme): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: { ...baseTooltip(theme), trigger: 'axis' },
    legend: { top: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: theme.textMuted, fontSize: 11 } },
    grid: { top: 34, right: 48, bottom: 28, left: 48 },
    xAxis: { type: 'category', data: data.labels, axisLabel: { color: theme.textMuted }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: [
      { type: 'value', name: '% / min', nameTextStyle: { color: theme.textMuted, fontSize: 10 }, axisLabel: { color: theme.textMuted }, splitLine: { lineStyle: { color: theme.divider } } },
      { type: 'value', name: 'sw/hr', nameTextStyle: { color: theme.textMuted, fontSize: 10 }, axisLabel: { color: theme.textMuted }, splitLine: { show: false } },
    ],
    series: [
      { name: 'Deep Work %', type: 'line', smooth: true, data: data.deepWorkPct, itemStyle: { color: theme.success } },
      { name: 'Avg Session (min)', type: 'line', smooth: true, data: data.avgSessionMin, itemStyle: { color: theme.primary } },
      { name: 'Switches / hr', type: 'line', yAxisIndex: 1, smooth: true, lineStyle: { type: 'dashed' }, data: data.switchesPerHr, itemStyle: { color: theme.warning } },
    ],
  };
}

export function buildTopTasksOption(data: TopTasksData, theme: ChartTheme): echarts.EChartsCoreOption {
  const reversed = [...data.items].reverse();
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex?: number }>) => {
        const item = reversed[params[0]?.dataIndex ?? 0];
        if (!item) return '';
        const sessNote =
          item.sessionCount > 0
            ? `<br/>${item.sessionCount} session${item.sessionCount === 1 ? '' : 's'} (avg ${formatDurationMinutes(item.avgSessionMin)})`
            : '';
        return `<strong>${escapeHtml(item.label)}</strong><br/>${formatDurationMinutes(item.totalMin)} (${item.pctOfTotal}%)${sessNote}`;
      },
    },
    grid: { top: 14, right: 32, bottom: 26, left: 130 },
    xAxis: { type: 'value', axisLabel: { color: theme.textMuted, formatter: (v: number) => formatDurationMinutes(v) }, splitLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'category', data: reversed.map((x) => (x.label.length > 20 ? `${x.label.slice(0, 19)}…` : x.label)), axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    series: [
      {
        type: 'bar',
        data: reversed.map((x) => ({ value: x.totalMin, itemStyle: { color: x.color, borderRadius: [0, 4, 4, 0] } })),
        label: { show: true, position: 'right', color: theme.textMuted, fontSize: 10, formatter: (p: { dataIndex: number }) => `${reversed[p.dataIndex]?.pctOfTotal ?? 0}%` },
      },
    ],
  };
}

export function buildFatigueCurveOption(data: FatigueCurveData, theme: ChartTheme): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: { ...baseTooltip(theme), trigger: 'axis' },
    legend: { top: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: theme.textMuted, fontSize: 11 } },
    grid: { top: 34, right: 44, bottom: 28, left: 48 },
    xAxis: { type: 'category', data: data.hours.map((h) => String(h).padStart(2, '0')), axisLabel: { color: theme.textMuted, fontSize: 10 }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: [
      { type: 'value', name: 'avg min', nameTextStyle: { color: theme.textMuted, fontSize: 10 }, axisLabel: { color: theme.textMuted }, splitLine: { lineStyle: { color: theme.divider } } },
      { type: 'value', name: 'sessions', nameTextStyle: { color: theme.textMuted, fontSize: 10 }, minInterval: 1, axisLabel: { color: theme.textMuted }, splitLine: { show: false } },
    ],
    series: [
      { name: 'Sessions', type: 'bar', barMaxWidth: 18, yAxisIndex: 1, data: data.sessionCountByHour, itemStyle: { color: theme.isDark ? 'rgba(148,163,184,0.28)' : 'rgba(148,163,184,0.35)', borderRadius: [5, 5, 0, 0] } },
      { name: 'Avg Session (min)', type: 'line', smooth: true, connectNulls: false, data: data.avgSessionMinByHour, itemStyle: { color: theme.primary } },
    ],
  };
}

export function buildFocusRatioOption(data: FocusRatioData, theme: ChartTheme): echarts.EChartsCoreOption {
  const totalWork = data.deepWorkMin + data.shallowWorkMin;
  const deepPct = totalWork > 0 ? Math.round((data.deepWorkMin / totalWork) * 100) : 0;
  const slices: DonutSlice[] = [
    { name: 'Deep Work', value: data.deepWorkMin, itemStyle: { color: theme.success } },
    { name: 'Shallow Work', value: data.shallowWorkMin, itemStyle: { color: theme.primary } },
    { name: 'Breaks', value: data.breakMin, itemStyle: { color: theme.warning } },
    { name: 'Idle (discarded)', value: data.idleMin, itemStyle: { color: '#9ca3af' } },
  ].filter((s) => s.value > 0);
  const hasData = slices.length > 0;
  return buildDonutOption(slices, hasData ? `${deepPct}%` : '—', hasData ? 'deep work' : 'No data', theme);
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
        const w = data.weeks[params[0]?.dataIndex ?? 0];
        if (!w) return '';
        return `<strong>${formatDisplayDate(w.startDay)} – ${formatDisplayDate(w.endDay)}</strong><br/>${formatDurationMinutes(w.totalMin)}`;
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
        markLine: {
          symbol: ['none', 'none'],
          silent: true,
          lineStyle: { color: theme.textMuted, type: 'dashed', width: 1 },
          label: { show: false },
          data: [{ yAxis: data.weeklyGoalMin }],
        },
      },
    ],
  };
}

export function buildBreakdownDonutOption(data: TopTasksData, theme: ChartTheme): echarts.EChartsCoreOption {
  const top = data.items.slice(0, 6);
  const restMin = data.items.slice(6).reduce((sum, x) => sum + x.totalMin, 0);
  const slices: DonutSlice[] = top.map((x) => ({
    name: x.label,
    value: x.totalMin,
    itemStyle: { color: x.color },
  }));
  if (restMin > 0) {
    slices.push({
      name: 'Other',
      value: restMin,
      itemStyle: { color: theme.isDark ? '#64748b' : '#94a3b8' },
    });
  }
  const hasData = slices.some((s) => s.value > 0);
  const itemLabel = `${data.items.length} item${data.items.length === 1 ? '' : 's'}`;
  return buildDonutOption(slices, hasData ? formatDurationMinutes(data.totalMin) : '0m', hasData ? itemLabel : 'No data', theme);
}
