import type {
  ChartTheme,
  EstimateAccuracyData,
  FatigueCurveData,
  FocusRatioData,
  FocusTrendData,
  HistogramData,
  HourHeatmapData,
  TopTasksData,
} from '../../domain/interfaces';
import { formatDurationMinutes, formatShortDate } from '../../domain/time';
import { baseTooltip, buildDonutOption, DonutSlice, echarts, escapeHtml } from './chartCore';

const HOUR_LABELS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));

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
        return p ? `<strong>${escapeHtml(p.name || '')}</strong><br/>${p.value || 0} ${escapeHtml(data.unit)}` : '';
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
        const hLabel = HOUR_LABELS[v[0]] ?? String(v[0]).padStart(2, '0');
        const mins = Number.isFinite(v[2]) ? v[2] : 0;
        return `<strong>${escapeHtml(data.days[v[1]] || '')} ${hLabel}:00</strong><br/>${formatDurationMinutes(mins)} focused`;
      },
    },
    grid: { top: 12, right: 16, bottom: 48, left: 64 },
    xAxis: { type: 'category', data: data.hours.map((h) => HOUR_LABELS[h] ?? String(h).padStart(2, '0')), axisLabel: { color: theme.textMuted, fontSize: 10 }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'category', inverse: true, data: data.days.map(formatShortDate), axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    visualMap: {
      min: 0,
      max: Number.isFinite(data.maxMinutes) ? Math.max(1, data.maxMinutes) : 1,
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
        const idx = params[0]?.dataIndex;
        const item = typeof idx === 'number' ? data.items[idx] : undefined;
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
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      formatter: (params: Array<{ dataIndex?: number; seriesName?: string; value?: number | null; color?: string }>) => {
        if (!Array.isArray(params) || params.length === 0) return '';
        const idx = params[0].dataIndex ?? 0;
        const header = data.labels[idx] || '';
        const lines: string[] = [];
        for (const p of params) {
          if (p.value === null || p.value === undefined) continue;
          const val = Number(p.value);
          if (!Number.isFinite(val)) continue;
          const name = p.seriesName || '';
          const dot = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${escapeHtml(String(p.color || ''))};margin-right:6px;"></span>`;
          let formatted: string;
          if (name.includes('%')) {
            formatted = `${Math.round(val)}%`;
          } else if (name.includes('min')) {
            formatted = formatDurationMinutes(val);
          } else if (name.includes('/ hr')) {
            formatted = `${Math.round(val * 10) / 10}/hr`;
          } else {
            formatted = String(val);
          }
          lines.push(`${dot}${escapeHtml(name)}: ${formatted}`);
        }
        return `<strong>${escapeHtml(header)}</strong>${lines.length ? '<br/>' + lines.join('<br/>') : ''}`;
      },
    },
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
  const count = data.items.length;
  const yLabels = new Array<string>(count);
  const barData = new Array(count);
  for (let i = 0; i < count; i++) {
    const item = data.items[count - 1 - i];
    yLabels[i] = item.label.length > 20 ? `${item.label.slice(0, 19)}…` : item.label;
    barData[i] = { value: item.totalMin, itemStyle: { color: item.color, borderRadius: [0, 4, 4, 0] } };
  }
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex?: number }>) => {
        const idx = params[0]?.dataIndex;
        const item = typeof idx === 'number' ? data.items[count - 1 - idx] : undefined;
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
    yAxis: { type: 'category', data: yLabels, axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    series: [
      {
        type: 'bar',
        data: barData,
        label: { show: true, position: 'right', color: theme.textMuted, fontSize: 10, formatter: (p: { dataIndex: number }) => `${data.items[count - 1 - p.dataIndex]?.pctOfTotal ?? 0}%` },
      },
    ],
  };
}

export function buildFatigueCurveOption(data: FatigueCurveData, theme: ChartTheme): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      formatter: (params: Array<{ dataIndex?: number; seriesName?: string; value?: number | null; color?: string }>) => {
        if (!Array.isArray(params) || params.length === 0) return '';
        const idx = params[0].dataIndex ?? 0;
        const h = data.hours[idx] ?? idx;
        const startLabel = HOUR_LABELS[h] ?? String(h).padStart(2, '0');
        const endH = (h + 1) % 24;
        const endLabel = HOUR_LABELS[endH] ?? String(endH).padStart(2, '0');
        const lines: string[] = [];
        for (const p of params) {
          if (p.value === null || p.value === undefined) continue;
          const val = Number(p.value);
          if (!Number.isFinite(val)) continue;
          const name = p.seriesName || '';
          const dot = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${escapeHtml(String(p.color || ''))};margin-right:6px;"></span>`;
          const formatted = name.includes('min') ? formatDurationMinutes(val) : String(Math.round(val));
          lines.push(`${dot}${escapeHtml(name)}: ${formatted}`);
        }
        return `<strong>${startLabel}:00–${endLabel}:00</strong>${lines.length ? '<br/>' + lines.join('<br/>') : ''}`;
      },
    },
    legend: { top: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: theme.textMuted, fontSize: 11 } },
    grid: { top: 34, right: 44, bottom: 28, left: 48 },
    xAxis: { type: 'category', data: data.hours.map((h) => HOUR_LABELS[h] ?? String(h).padStart(2, '0')), axisLabel: { color: theme.textMuted, fontSize: 10 }, axisLine: { lineStyle: { color: theme.divider } } },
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
  const slices: DonutSlice[] = [];
  if (data.deepWorkMin > 0) slices.push({ name: 'Deep Work', value: data.deepWorkMin, itemStyle: { color: theme.success } });
  if (data.shallowWorkMin > 0) slices.push({ name: 'Shallow Work', value: data.shallowWorkMin, itemStyle: { color: theme.primary } });
  if (data.breakMin > 0) slices.push({ name: 'Breaks', value: data.breakMin, itemStyle: { color: theme.warning } });
  if (data.idleMin > 0) slices.push({ name: 'Idle (discarded)', value: data.idleMin, itemStyle: { color: '#9ca3af' } });
  const hasData = slices.length > 0;
  return buildDonutOption(slices, hasData ? `${deepPct}%` : '—', hasData ? 'deep work' : 'No data', theme);
}

export function buildBreakdownDonutOption(data: TopTasksData, theme: ChartTheme): echarts.EChartsCoreOption {
  const top = data.items.slice(0, 6);
  let restMin = 0;
  for (let i = 6; i < data.items.length; i++) restMin += data.items[i].totalMin;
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
  const safeTotal = Number.isFinite(data.totalMin) ? data.totalMin : 0;
  return buildDonutOption(slices, hasData ? formatDurationMinutes(safeTotal) : '0m', hasData ? itemLabel : 'No data', theme);
}
