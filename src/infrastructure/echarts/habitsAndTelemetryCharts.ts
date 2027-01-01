import type {
  ChartTheme,
  DeviceBreakdownData,
  GoalHistoryData,
  HabitAnalyticsData,
  PlanAdherenceData,
  RescheduleRecurringData,
  TagTrendData,
  VelocityData,
} from '../../domain/interfaces';
import { colorForKey } from '../../domain/config';
import { formatDisplayDate, formatDurationMinutes, formatShortDate } from '../../domain/time';
import { baseTooltip, buildDonutOption, DonutSlice, echarts, escapeHtml } from './chartCore';

export function buildHabitsTrendOption(data: HabitAnalyticsData, theme: ChartTheme): echarts.EChartsCoreOption {
  const count = data.trendBuckets.length;
  const labels = new Array<string>(count);
  const values = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const b = data.trendBuckets[i];
    labels[i] = b.label;
    values[i] = b.activeEntries;
  }
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      formatter: (params: Array<{ dataIndex?: number }>) => {
        const idx = params[0]?.dataIndex;
        const b = typeof idx === 'number' ? data.trendBuckets[idx] : undefined;
        if (!b) return '';
        return `<strong>${escapeHtml(b.label)}</strong><br/>${b.activeEntries} check-in${b.activeEntries === 1 ? '' : 's'}`;
      },
    },
    grid: { top: 20, right: 20, bottom: 28, left: 40 },
    xAxis: { type: 'category', data: labels, axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', minInterval: 1, axisLabel: { color: theme.textMuted }, splitLine: { lineStyle: { color: theme.divider } } },
    series: [
      {
        name: 'Check-ins',
        type: 'bar',
        barMaxWidth: 28,
        data: values,
        itemStyle: { color: theme.isDark ? 'rgba(59,130,246,0.32)' : 'rgba(59,130,246,0.22)', borderRadius: [5, 5, 0, 0] },
      },
      {
        name: 'Trend',
        type: 'line',
        smooth: true,
        symbolSize: 7,
        data: values,
        lineStyle: { color: theme.primary, width: 2.5 },
        itemStyle: { color: theme.primary },
      },
    ],
  };
}

export function buildHabitsOption(data: HabitAnalyticsData, theme: ChartTheme): echarts.EChartsCoreOption {
  const showZoom = data.days.length > 10;
  const seriesCount = Math.min(8, data.items.length);
  const series = new Array(seriesCount);
  for (let i = 0; i < seriesCount; i++) {
    const item = data.items[i];
    series[i] = {
      name: item.isStopwatch ? `${item.title} (min)` : item.title,
      type: 'bar',
      barMaxWidth: 20,
      itemStyle: { color: colorForKey(item.id), borderRadius: [5, 5, 0, 0] },
      data: item.values,
      emphasis: { focus: 'series' },
    };
  }

  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex?: number; seriesIndex?: number; seriesName?: string; value?: number; color?: string }>) => {
        if (!Array.isArray(params) || params.length === 0) return '';
        const idx = params[0].dataIndex ?? 0;
        const day = data.days[idx] || '';
        const lines: string[] = [];
        for (const p of params) {
          const val = Number(p.value);
          if (!Number.isFinite(val) || val <= 0) continue;
          const sIdx = p.seriesIndex ?? -1;
          const item = sIdx >= 0 && sIdx < seriesCount ? data.items[sIdx] : undefined;
          const dot = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${escapeHtml(String(p.color || ''))};margin-right:6px;"></span>`;
          const formatted = item?.isStopwatch ? formatDurationMinutes(val) : String(val);
          lines.push(`${dot}${escapeHtml(item ? item.title : p.seriesName || '')}: ${formatted}`);
        }
        return `<strong>${escapeHtml(formatDisplayDate(day))}</strong>${lines.length ? '<br/>' + lines.join('<br/>') : '<br/>No check-ins'}`;
      },
    },
    legend: { type: 'scroll', bottom: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: theme.textMuted, fontSize: 11 } },
    grid: { top: 20, right: 20, bottom: showZoom ? 72 : 48, left: 44 },
    xAxis: { type: 'category', data: data.days.map(formatShortDate), axisLabel: { color: theme.textMuted }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', minInterval: 1, axisLabel: { color: theme.textMuted }, splitLine: { lineStyle: { color: theme.divider } } },
    dataZoom: showZoom
      ? [
          { type: 'inside', xAxisIndex: 0, zoomOnMouseWheel: 'shift' },
          { type: 'slider', xAxisIndex: 0, height: 18, bottom: 26, borderColor: theme.divider, textStyle: { color: theme.textMuted } },
        ]
      : undefined,
    series,
  };
}

export function buildVelocityOption(data: VelocityData, theme: ChartTheme): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      formatter: (params: Array<{ dataIndex?: number; seriesName?: string; value?: number | null; color?: string }>) => {
        if (!Array.isArray(params) || params.length === 0) return '';
        const idx = params[0].dataIndex ?? 0;
        const day = data.days[idx] || '';
        const lines: string[] = [];
        for (const p of params) {
          if (p.value === null || p.value === undefined) continue;
          const val = Number(p.value);
          if (!Number.isFinite(val)) continue;
          const name = p.seriesName || '';
          const dot = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${escapeHtml(String(p.color || ''))};margin-right:6px;"></span>`;
          const rounded = Math.round(val);
          const formatted = name.includes('Accuracy') ? `${rounded}%` : `${rounded} task${rounded === 1 ? '' : 's'}`;
          lines.push(`${dot}${escapeHtml(name)}: ${formatted}`);
        }
        return `<strong>${escapeHtml(formatDisplayDate(day))}</strong>${lines.length ? '<br/>' + lines.join('<br/>') : ''}`;
      },
    },
    legend: { top: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: theme.textMuted, fontSize: 11 } },
    grid: { top: 34, right: 44, bottom: 28, left: 40 },
    xAxis: { type: 'category', data: data.days.map(formatShortDate), axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: [
      { type: 'value', minInterval: 1, axisLabel: { color: theme.textMuted }, splitLine: { lineStyle: { color: theme.divider } } },
      { type: 'value', min: 0, max: 100, axisLabel: { color: theme.textMuted, formatter: '{value}%' }, splitLine: { show: false } },
    ],
    series: [
      { name: 'Completed', type: 'bar', barMaxWidth: 22, data: data.completedCounts, itemStyle: { color: theme.primary, borderRadius: [4, 4, 0, 0] } },
      { name: 'Est. Accuracy', type: 'line', smooth: true, connectNulls: true, yAxisIndex: 1, data: data.accuracyPctByDay, itemStyle: { color: theme.success } },
    ],
  };
}

export function buildTagTrendOption(data: TagTrendData, theme: ChartTheme): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex?: number; seriesName?: string; value?: number; color?: string }>) => {
        if (!Array.isArray(params) || params.length === 0) return '';
        const idx = params[0].dataIndex ?? 0;
        const day = data.days[idx] || '';
        let total = 0;
        const lines: string[] = [];
        for (const p of params) {
          const val = Number(p.value) || 0;
          if (val <= 0) continue;
          total += val;
          const dot = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${escapeHtml(String(p.color || ''))};margin-right:6px;"></span>`;
          lines.push(`${dot}${escapeHtml(p.seriesName || '')}: ${formatDurationMinutes(val)}`);
        }
        return `<strong>${escapeHtml(formatDisplayDate(day))}</strong> · ${formatDurationMinutes(total)}${lines.length ? '<br/>' + lines.join('<br/>') : ''}`;
      },
    },
    legend: { type: 'scroll', bottom: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: theme.textMuted, fontSize: 11 } },
    grid: { top: 18, right: 18, bottom: 44, left: 48 },
    xAxis: { type: 'category', data: data.days.map(formatShortDate), axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', axisLabel: { color: theme.textMuted, formatter: (v: number) => formatDurationMinutes(v) }, splitLine: { lineStyle: { color: theme.divider } } },
    series: data.series.map((s) => ({
      name: s.name,
      type: 'bar',
      stack: 'tags',
      barMaxWidth: 26,
      data: s.valuesMin,
      itemStyle: { color: s.color },
    })),
  };
}

export function buildRescheduleOption(data: RescheduleRecurringData, theme: ChartTheme): echarts.EChartsCoreOption {
  const hasRec = data.recurringItems.length > 0;
  let labels: string[];
  let series: echarts.EChartsCoreOption[];
  if (hasRec) {
    const count = Math.min(10, data.recurringItems.length);
    labels = new Array<string>(count);
    const done = new Array<number>(count);
    const skipped = new Array<number>(count);
    const missed = new Array<number>(count);
    for (let i = 0; i < count; i++) {
      const r = data.recurringItems[i];
      labels[i] = r.title;
      done[i] = r.done;
      skipped[i] = r.skipped;
      missed[i] = r.missed;
    }
    series = [
      { name: 'Completed', type: 'bar', stack: 'rec', barMaxWidth: 24, data: done, itemStyle: { color: theme.success } },
      { name: "Skipped (Won't do)", type: 'bar', stack: 'rec', barMaxWidth: 24, data: skipped, itemStyle: { color: theme.warning } },
      { name: 'Missed', type: 'bar', stack: 'rec', barMaxWidth: 24, data: missed, itemStyle: { color: theme.danger } },
    ];
  } else {
    labels = data.rescheduleByDay.days.map(formatShortDate);
    series = [{ name: 'Reschedules', type: 'bar', barMaxWidth: 24, data: data.rescheduleByDay.counts, itemStyle: { color: theme.warning, borderRadius: [4, 4, 0, 0] } }];
  }
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: { ...baseTooltip(theme), trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { top: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: theme.textMuted, fontSize: 11 } },
    grid: { top: 32, right: 18, bottom: 32, left: 40 },
    xAxis: { type: 'category', data: labels, axisLabel: { color: theme.textMuted, fontSize: 10, width: 80, overflow: 'truncate' }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', minInterval: 1, axisLabel: { color: theme.textMuted }, splitLine: { lineStyle: { color: theme.divider } } },
    series,
  };
}

export function buildGoalHistoryOption(data: GoalHistoryData, theme: ChartTheme): echarts.EChartsCoreOption {
  const hitStyle = { color: theme.success, borderRadius: [4, 4, 0, 0] };
  const missStyle = { color: theme.primary, borderRadius: [4, 4, 0, 0] };
  const count = data.actualMin.length;
  const barData = new Array(count);
  for (let i = 0; i < count; i++) {
    const v = data.actualMin[i];
    const goal = data.goalMin[i] ?? 0;
    barData[i] = { value: v, itemStyle: v >= goal && goal > 0 ? hitStyle : missStyle };
  }
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      formatter: (params: Array<{ dataIndex?: number; seriesName?: string; value?: number; color?: string }>) => {
        if (!Array.isArray(params) || params.length === 0) return '';
        const idx = params[0].dataIndex ?? 0;
        const day = data.days[idx] || '';
        const lines: string[] = [];
        for (const p of params) {
          const val = Number(p.value);
          if (!Number.isFinite(val)) continue;
          const dot = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${escapeHtml(String(p.color || ''))};margin-right:6px;"></span>`;
          lines.push(`${dot}${escapeHtml(p.seriesName || '')}: ${formatDurationMinutes(val)}`);
        }
        return `<strong>${escapeHtml(formatDisplayDate(day))}</strong>${lines.length ? '<br/>' + lines.join('<br/>') : ''}`;
      },
    },
    legend: { top: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: theme.textMuted, fontSize: 11 } },
    grid: { top: 32, right: 18, bottom: 28, left: 48 },
    xAxis: { type: 'category', data: data.days.map(formatShortDate), axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', axisLabel: { color: theme.textMuted, formatter: (v: number) => formatDurationMinutes(v) }, splitLine: { lineStyle: { color: theme.divider } } },
    series: [
      {
        name: 'Tracked',
        type: 'bar',
        barMaxWidth: 24,
        data: barData,
      },
      { name: 'Target (that day)', type: 'line', step: 'middle', symbol: 'none', data: data.goalMin, lineStyle: { color: theme.warning, type: 'dashed', width: 2 } },
    ],
  };
}

export function buildDeviceBreakdownOption(data: DeviceBreakdownData, theme: ChartTheme): echarts.EChartsCoreOption {
  const slices: DonutSlice[] = data.items.map((x) => ({
    name: x.label,
    value: x.workMin,
    itemStyle: { color: x.color },
  }));
  const hasData = slices.length > 0;
  return buildDonutOption(slices, hasData ? formatDurationMinutes(data.totalMin) : '0m', `${data.items.length} device${data.items.length === 1 ? '' : 's'}`, theme);
}

export function buildPlanAdherenceOption(data: PlanAdherenceData, theme: ChartTheme): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: { ...baseTooltip(theme), trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { top: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: theme.textMuted, fontSize: 11 } },
    grid: { top: 32, right: 18, bottom: 28, left: 40 },
    xAxis: { type: 'category', data: data.days.map(formatShortDate), axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', minInterval: 1, axisLabel: { color: theme.textMuted }, splitLine: { lineStyle: { color: theme.divider } } },
    series: [
      { name: 'Planned', type: 'bar', barMaxWidth: 16, data: data.plannedCounts, itemStyle: { color: theme.isDark ? '#64748b' : '#94a3b8', borderRadius: [4, 4, 0, 0] } },
      { name: 'Done (planned)', type: 'bar', barMaxWidth: 16, data: data.completedPlannedCounts, itemStyle: { color: theme.success, borderRadius: [4, 4, 0, 0] } },
      { name: 'Done (unplanned)', type: 'bar', barMaxWidth: 16, data: data.unplannedCompletedCounts, itemStyle: { color: theme.warning, borderRadius: [4, 4, 0, 0] } },
    ],
  };
}
