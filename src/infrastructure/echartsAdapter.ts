import * as echarts from 'echarts/core';
import { BarChart, CustomChart, HeatmapChart, LineChart, PieChart } from 'echarts/charts';
import {
  CalendarComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type {
  ChartAdapter,
  ChartHandle,
  ChartTheme,
  DailyBarsData,
  EstimateAccuracyData,
  FatigueCurveData,
  FocusRatioData,
  FocusTrendData,
  GanttData,
  GanttSegment,
  HabitAnalyticsData,
  HistogramData,
  HourHeatmapData,
  MonthCalendarData,
  TopTasksData,
  WorkdayDriftData,
  YearOverviewData,
} from '../domain/interfaces';
import { formatClockFromMinutes, formatDisplayDate, formatDisplayMonth, formatDurationMinutes, formatShortDate } from '../domain/time';

echarts.use([
  BarChart,
  LineChart,
  HeatmapChart,
  CustomChart,
  PieChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkLineComponent,
  CalendarComponent,
  VisualMapComponent,
  DataZoomComponent,
  CanvasRenderer,
]);

export function readThemeFromCss(): ChartTheme {
  const cs = getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  const isDarkFlag = pick('--is-dark-theme', '');
  const isDark =
    isDarkFlag === '1' ||
    (isDarkFlag === '' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  return {
    isDark,
    bg: pick('--bg', isDark ? '#141414' : '#f8f9fa'),
    cardBg: pick('--card-bg', isDark ? '#1f1f1f' : '#ffffff'),
    text: pick('--text-color', isDark ? '#f1f5f9' : '#1e293b'),
    textMuted: pick('--text-color-muted', isDark ? '#94a3b8' : '#64748b'),
    divider: pick('--divider-color', isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.12)'),
    primary: pick('--c-primary', '#3b82f6'),
    success: pick('--color-success', '#10b981'),
    warning: pick('--color-warning', '#f59e0b'),
    danger: pick('--color-danger', '#ef4444'),
    fontFamily: pick('--font-primary-stack', 'system-ui, -apple-system, sans-serif'),
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function baseTooltip(theme: ChartTheme) {
  return {
    backgroundColor: theme.isDark ? '#27272a' : '#ffffff',
    borderColor: theme.divider,
    textStyle: { color: theme.text, fontFamily: theme.fontFamily, fontSize: 12 },
  };
}

function createManagedChart<T>(
  el: HTMLElement,
  initialData: T,
  initialTheme: ChartTheme,
  buildOption: (data: T, theme: ChartTheme) => echarts.EChartsCoreOption,
  getIdleHoverRefreshMs: () => number,
  onClick?: (params: unknown) => void,
): ChartHandle<T> {
  const instance = echarts.init(el, undefined, { renderer: 'canvas' });
  let lastKey = '';
  let isHovered = false;
  let lastPointerMoveAt = 0;
  let pending: { data: T; theme: ChartTheme; key: string } | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const applyImmediate = (data: T, theme: ChartTheme, key: string, animate: boolean) => {
    const opt = buildOption(data, theme);
    if (!animate) {
      opt.animation = false;
      opt.animationDuration = 0;
      opt.animationDurationUpdate = 0;
    }
    instance.setOption(opt, { notMerge: true });
    lastKey = key;
    pending = null;
    clearIdleTimer();
  };

  const scheduleIdleFlush = () => {
    clearIdleTimer();
    const idleMs = getIdleHoverRefreshMs();
    if (!isHovered || !pending || idleMs <= 0) return;
    const remaining = Math.max(0, idleMs - (Date.now() - lastPointerMoveAt));
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (pending) applyImmediate(pending.data, pending.theme, pending.key, false);
    }, remaining);
  };

  const onPointerEnter = () => {
    isHovered = true;
    lastPointerMoveAt = Date.now();
    if (pending) scheduleIdleFlush();
  };
  const onPointerMove = () => {
    lastPointerMoveAt = Date.now();
    if (pending) scheduleIdleFlush();
  };
  const onPointerLeave = () => {
    isHovered = false;
    clearIdleTimer();
    if (pending) applyImmediate(pending.data, pending.theme, pending.key, false);
  };

  el.addEventListener('pointerenter', onPointerEnter);
  el.addEventListener('pointermove', onPointerMove);
  el.addEventListener('pointerleave', onPointerLeave);

  applyImmediate(initialData, initialTheme, JSON.stringify([initialData, initialTheme]), true);

  if (onClick) {
    instance.on('click', onClick);
  }

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => instance.resize());
    resizeObserver.observe(el);
  }

  return {
    update: (data: T, theme: ChartTheme) => {
      const key = JSON.stringify([data, theme]);
      if (key === lastKey) return;
      const idleMs = getIdleHoverRefreshMs();
      if (isHovered && (idleMs <= 0 || Date.now() - lastPointerMoveAt < idleMs)) {
        pending = { data, theme, key };
        scheduleIdleFlush();
        return;
      }
      applyImmediate(data, theme, key, false);
    },
    resize: () => instance.resize(),
    dispose: () => {
      clearIdleTimer();
      if (onClick) instance.off('click', onClick);
      el.removeEventListener('pointerenter', onPointerEnter);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerleave', onPointerLeave);
      resizeObserver?.disconnect();
      resizeObserver = null;
      instance.dispose();
    },
  };
}

const GANTT_KIND_LABELS: Record<GanttSegment['kind'], string> = {
  work: 'Work',
  live: 'Live',
  break: 'Break',
  idle: 'Idle',
};

function ganttItemStyle(seg: GanttSegment, theme: ChartTheme) {
  if (seg.kind === 'break') {
    return { color: theme.isDark ? 'rgba(148,163,184,0.28)' : 'rgba(148,163,184,0.35)' };
  }
  if (seg.kind === 'idle') {
    return {
      color: theme.isDark ? 'rgba(156,163,175,0.2)' : 'rgba(156,163,175,0.25)',
      borderColor: theme.textMuted,
      borderWidth: 1,
      borderType: 'dashed' as const,
    };
  }
  return {
    color: seg.color,
    borderColor: seg.kind === 'live' ? theme.text : 'transparent',
    borderWidth: seg.kind === 'live' ? 1.5 : 0,
  };
}

function buildGanttOption(data: GanttData, theme: ChartTheme): echarts.EChartsCoreOption {
  const rows = [...data.rows].reverse();
  const rowCount = rows.length;
  const seriesData = data.segments.map((seg) => ({
    value: [
      rowCount - 1 - seg.rowIndex,
      seg.startMin,
      seg.endMin,
      seg.durationSec,
      seg.kind,
      seg.label,
      seg.parentTitle || '',
      seg.hasNotes ? 1 : 0,
    ],
    seg,
    itemStyle: ganttItemStyle(seg, theme),
  }));

  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'item',
      formatter: (params: { value?: Array<number | string> }) => {
        const v = params.value;
        if (!v) return '';
        const kindLabel = GANTT_KIND_LABELS[String(v[4]) as GanttSegment['kind']] || 'Work';
        const parentLine = v[6] ? `<div style="opacity:0.75;font-size:11px">${escapeHtml(String(v[6]))} →</div>` : '';
        const notesHint = v[7] ? '<div style="opacity:0.8;font-size:11px;margin-top:2px">Click to view notes</div>' : '';
        return (
          `${parentLine}<strong>${escapeHtml(String(v[5]))}</strong><br/>` +
          `${kindLabel} · ${formatClockFromMinutes(Number(v[1]))}–${formatClockFromMinutes(Number(v[2]))} ` +
          `(${formatDurationMinutes(Number(v[3]) / 60)})${notesHint}`
        );
      },
    },
    grid: { top: 18, right: 20, bottom: 48, left: rowCount === 1 ? 60 : 88 },
    xAxis: {
      type: 'value',
      min: data.minMinute,
      max: data.maxMinute,
      interval: 60,
      axisLabel: { color: theme.textMuted, formatter: (val: number) => formatClockFromMinutes(val) },
      splitLine: { lineStyle: { color: theme.divider } },
    },
    yAxis: {
      type: 'category',
      data: rows.map(formatShortDate),
      axisLabel: { color: theme.textMuted },
      axisLine: { lineStyle: { color: theme.divider } },
    },
    dataZoom: [
      { type: 'inside', xAxisIndex: 0, filterMode: 'none' },
      { type: 'slider', xAxisIndex: 0, filterMode: 'none', height: 18, bottom: 8, borderColor: theme.divider, textStyle: { color: theme.textMuted } },
    ],
    series: [
      {
        type: 'custom',
        renderItem: (
          _params: unknown,
          api: {
            value: (idx: number) => number | string;
            coord: (pt: [number, number]) => [number, number];
            size: (sz: [number, number]) => [number, number];
            style: () => Record<string, unknown>;
          },
        ) => {
          const rowIdx = Number(api.value(0));
          const start = api.coord([Number(api.value(1)), rowIdx]);
          const end = api.coord([Number(api.value(2)), rowIdx]);
          const barHeight = Math.min(34, Math.max(12, api.size([0, 1])[1] * 0.62));
          const width = Math.max(2, end[0] - start[0]);
          const yTop = start[1] - barHeight / 2;
          const rect = {
            type: 'rect',
            shape: { x: start[0], y: yTop, width, height: barHeight, r: 3 },
            style: api.style(),
          };
          const kind = String(api.value(4));
          if ((kind !== 'work' && kind !== 'live') || width < 60) {
            return rect;
          }
          const rawTitle = String(api.value(5));
          const durationLabel = formatDurationMinutes(Number(api.value(3)) / 60);
          const text = width >= 120 ? `${rawTitle} · ${durationLabel}` : rawTitle;
          return {
            type: 'group',
            children: [
              rect,
              {
                type: 'text',
                silent: true,
                style: {
                  x: start[0] + 6,
                  y: start[1],
                  text,
                  fill: '#ffffff',
                  textVerticalAlign: 'middle',
                  fontSize: 11,
                  fontWeight: 500,
                  fontFamily: theme.fontFamily,
                  width: Math.max(0, width - 12),
                  overflow: 'truncate',
                  ellipsis: '…',
                },
              },
            ],
          };
        },
        encode: { x: [1, 2], y: 0 },
        data: seriesData,
      },
    ],
  };
}

function buildDailyBarsOption(data: DailyBarsData, theme: ChartTheme): echarts.EChartsCoreOption {
  const showZoom = data.days.length > 10;
  const series: echarts.EChartsCoreOption[] = data.series.map((s) => ({
    name: s.name,
    type: 'bar',
    stack: 'total',
    data: s.valuesMin,
    itemStyle: { color: s.color },
    emphasis: { focus: 'series' },
  }));

  if (series.length === 0) {
    series.push({ name: 'Tracked', type: 'bar', data: data.days.map(() => 0), itemStyle: { color: theme.primary } });
  }

  series[0] = {
    ...series[0],
    markLine: {
      symbol: ['none', 'none'],
      silent: true,
      lineStyle: { color: theme.warning, type: 'dashed', width: 1.5 },
      label: { color: theme.warning, formatter: `Goal ${formatDurationMinutes(data.goalMinutes)}`, position: 'insideEndTop' },
      data: [{ yAxis: data.goalMinutes }],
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
        const total = params.reduce((a, p) => a + (Number(p.value) || 0), 0);
        const lines = params
          .filter((p) => (Number(p.value) || 0) > 0)
          .map(
            (p) =>
              `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color};margin-right:6px;"></span>` +
              `${escapeHtml(p.seriesName || '')}: ${formatDurationMinutes(Number(p.value) || 0)}`,
          );
        const dailyNote = data.dailyOnlyDays.includes(fullDay) ? '<br/><em style="opacity:0.75">Daily total only</em>' : '';
        return `<strong>${formatDisplayDate(fullDay)}</strong> · ${formatDurationMinutes(total)}${lines.length ? '<br/>' + lines.join('<br/>') : ''}${dailyNote}`;
      },
    },
    legend: { type: 'scroll', top: 0, textStyle: { color: theme.textMuted } },
    grid: { top: 34, right: 20, bottom: showZoom ? 48 : 28, left: 48 },
    xAxis: { type: 'category', data: data.days.map(formatShortDate), axisLabel: { color: theme.textMuted }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', axisLabel: { color: theme.textMuted, formatter: (v: number) => formatDurationMinutes(v) }, splitLine: { lineStyle: { color: theme.divider } } },
    dataZoom: showZoom
      ? [
          { type: 'inside', xAxisIndex: 0 },
          { type: 'slider', xAxisIndex: 0, height: 18, bottom: 8, borderColor: theme.divider, textStyle: { color: theme.textMuted } },
        ]
      : undefined,
    series,
  };
}

function buildHistogramOption(data: HistogramData, theme: ChartTheme, color: string): echarts.EChartsCoreOption {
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

function buildHourHeatmapOption(data: HourHeatmapData, theme: ChartTheme): echarts.EChartsCoreOption {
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

function buildEstimateAccuracyOption(data: EstimateAccuracyData, theme: ChartTheme): echarts.EChartsCoreOption {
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
    legend: { top: 0, textStyle: { color: theme.textMuted } },
    grid: { top: 32, right: 18, bottom: 32, left: 110 },
    xAxis: { type: 'value', axisLabel: { color: theme.textMuted, formatter: (v: number) => formatDurationMinutes(v) }, splitLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'category', data: labels, axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    series: [
      { name: 'Estimated', type: 'bar', data: data.items.map((x) => x.estimatedMin), itemStyle: { color: theme.isDark ? '#64748b' : '#94a3b8', borderRadius: [0, 3, 3, 0] } },
      { name: 'Actual', type: 'bar', data: data.items.map((x) => x.actualMin), itemStyle: { color: theme.primary, borderRadius: [0, 3, 3, 0] } },
    ],
  };
}

function buildCalendarHeatmapOption(
  range: string,
  cells: Array<[string, number]>,
  maxMinutes: number,
  cellHeight: number,
  showMonthLabel: boolean,
  theme: ChartTheme,
): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      formatter: (params: { value?: [string, number] }) => {
        const v = params.value;
        return v ? `<strong>${formatDisplayDate(v[0])}</strong><br/>${formatDurationMinutes(v[1])} tracked` : '';
      },
    },
    visualMap: {
      min: 0,
      max: maxMinutes,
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
      cellSize: ['auto', cellHeight],
      yearLabel: { show: false },
      monthLabel: { show: showMonthLabel, color: theme.textMuted, fontSize: 10 },
      dayLabel: { color: theme.textMuted, firstDay: 1, fontSize: 10 },
      splitLine: { show: false },
      itemStyle: { borderColor: theme.cardBg, borderWidth: showMonthLabel ? 2 : 3, color: theme.isDark ? '#1e293b' : '#f1f5f9' },
    },
    series: [{ type: 'heatmap', coordinateSystem: 'calendar', data: cells }],
  };
}

function buildFocusTrendOption(data: FocusTrendData, theme: ChartTheme): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: { ...baseTooltip(theme), trigger: 'axis' },
    legend: { top: 0, textStyle: { color: theme.textMuted } },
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

function buildTopTasksOption(data: TopTasksData, theme: ChartTheme): echarts.EChartsCoreOption {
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

function buildFatigueCurveOption(data: FatigueCurveData, theme: ChartTheme): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: { ...baseTooltip(theme), trigger: 'axis' },
    legend: { top: 0, textStyle: { color: theme.textMuted } },
    grid: { top: 34, right: 44, bottom: 28, left: 48 },
    xAxis: { type: 'category', data: data.hours.map((h) => String(h).padStart(2, '0')), axisLabel: { color: theme.textMuted, fontSize: 10 }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: [
      { type: 'value', name: 'avg min', nameTextStyle: { color: theme.textMuted, fontSize: 10 }, axisLabel: { color: theme.textMuted }, splitLine: { lineStyle: { color: theme.divider } } },
      { type: 'value', name: 'sessions', nameTextStyle: { color: theme.textMuted, fontSize: 10 }, minInterval: 1, axisLabel: { color: theme.textMuted }, splitLine: { show: false } },
    ],
    series: [
      { name: 'Sessions', type: 'bar', yAxisIndex: 1, data: data.sessionCountByHour, itemStyle: { color: theme.isDark ? 'rgba(148,163,184,0.28)' : 'rgba(148,163,184,0.35)', borderRadius: [3, 3, 0, 0] } },
      { name: 'Avg Session (min)', type: 'line', smooth: true, connectNulls: false, data: data.avgSessionMinByHour, itemStyle: { color: theme.primary } },
    ],
  };
}

function buildFocusRatioOption(data: FocusRatioData, theme: ChartTheme): echarts.EChartsCoreOption {
  const slices = [
    { name: 'Deep Work', value: data.deepWorkMin, itemStyle: { color: theme.success } },
    { name: 'Shallow Work', value: data.shallowWorkMin, itemStyle: { color: theme.primary } },
    { name: 'Breaks', value: data.breakMin, itemStyle: { color: theme.warning } },
    { name: 'Idle (discarded)', value: data.idleMin, itemStyle: { color: '#9ca3af' } },
  ].filter((s) => s.value > 0);

  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'item',
      formatter: (p: { name?: string; value?: number; percent?: number }) => {
        if (!p.name || p.name === 'No data') return '';
        return `<strong>${escapeHtml(p.name)}</strong><br/>${formatDurationMinutes(Number(p.value) || 0)} (${p.percent ?? 0}%)`;
      },
    },
    legend: { bottom: 0, textStyle: { color: theme.textMuted, fontSize: 11 } },
    series: [
      {
        type: 'pie',
        radius: ['48%', '74%'],
        center: ['50%', '44%'],
        label: { show: false },
        emphasis: { label: { show: true, fontWeight: 'bold', color: theme.text } },
        data: slices.length > 0 ? slices : [{ name: 'No data', value: 1, itemStyle: { color: theme.divider } }],
      },
    ],
  };
}

function buildWorkdayDriftOption(data: WorkdayDriftData, theme: ChartTheme): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ dataIndex?: number }>) => {
        const idx = params[0]?.dataIndex ?? 0;
        const label = data.labels[idx] || '';
        const s = data.startMin[idx] ?? 0;
        const e = data.endMin[idx] ?? 0;
        return `<strong>${label}</strong><br/>${formatClockFromMinutes(s)} – ${formatClockFromMinutes(e)} (${formatDurationMinutes(e - s)})`;
      },
    },
    grid: { top: 20, right: 20, bottom: 28, left: 52 },
    xAxis: { type: 'category', data: data.labels, axisLabel: { color: theme.textMuted, fontSize: 11 }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: {
      type: 'value',
      min: Math.max(0, Math.floor((Math.min(...data.startMin, 8 * 60) - 60) / 60) * 60),
      max: Math.ceil((Math.max(...data.endMin, 19 * 60) + 60) / 60) * 60,
      interval: 120,
      axisLabel: { color: theme.textMuted, formatter: (v: number) => formatClockFromMinutes(v) },
      splitLine: { lineStyle: { color: theme.divider } },
    },
    series: [
      { name: 'Offset', type: 'bar', stack: 'span', silent: true, itemStyle: { color: 'transparent' }, data: data.startMin },
      {
        name: 'Workday Span',
        type: 'bar',
        stack: 'span',
        itemStyle: { color: theme.primary, borderRadius: 3 },
        data: data.spanMin,
        markLine: {
          symbol: ['none', 'none'],
          silent: true,
          lineStyle: { color: theme.warning, type: 'dashed', width: 1 },
          label: { color: theme.warning, formatter: '19:00', position: 'insideEndTop' },
          data: [{ yAxis: 19 * 60 }],
        },
      },
    ],
  };
}

function buildYearMonthlyBarsOption(data: YearOverviewData, theme: ChartTheme): echarts.EChartsCoreOption {
  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ name?: string; value?: number }>) => {
        const p = params[0];
        return p ? `<strong>${formatDisplayMonth(p.name || '')}</strong><br/>${formatDurationMinutes(Number(p.value) || 0)}` : '';
      },
    },
    grid: { top: 20, right: 18, bottom: 28, left: 48 },
    xAxis: { type: 'category', data: data.months.map((m) => m.slice(5)), axisLabel: { color: theme.textMuted }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', axisLabel: { color: theme.textMuted, formatter: (v: number) => formatDurationMinutes(v) }, splitLine: { lineStyle: { color: theme.divider } } },
    series: [{ type: 'bar', data: data.monthTotalsMin, itemStyle: { color: theme.primary, borderRadius: [4, 4, 0, 0] } }],
  };
}

function buildHabitsOption(data: HabitAnalyticsData, theme: ChartTheme): echarts.EChartsCoreOption {
  const showZoom = data.days.length > 10;
  const series = data.items.slice(0, 8).map((item) => ({
    name: item.isStopwatch ? `${item.title} (min)` : item.title,
    type: 'bar',
    data: item.values,
    emphasis: { focus: 'series' },
  }));

  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: { ...baseTooltip(theme), trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { type: 'scroll', top: 0, textStyle: { color: theme.textMuted } },
    grid: { top: 34, right: 20, bottom: showZoom ? 48 : 28, left: 44 },
    xAxis: { type: 'category', data: data.days.map(formatShortDate), axisLabel: { color: theme.textMuted }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', minInterval: 1, axisLabel: { color: theme.textMuted }, splitLine: { lineStyle: { color: theme.divider } } },
    dataZoom: showZoom
      ? [
          { type: 'inside', xAxisIndex: 0 },
          { type: 'slider', xAxisIndex: 0, height: 18, bottom: 8, borderColor: theme.divider, textStyle: { color: theme.textMuted } },
        ]
      : undefined,
    series,
  };
}

export function createEChartsAdapter(getIdleHoverRefreshMs: () => number = () => 180_000): ChartAdapter {
  const mount = <T>(
    el: HTMLElement,
    data: T,
    theme: ChartTheme,
    buildOption: (data: T, theme: ChartTheme) => echarts.EChartsCoreOption,
    onClick?: (params: unknown) => void,
  ) => createManagedChart(el, data, theme, buildOption, getIdleHoverRefreshMs, onClick);

  return {
    mountGantt: (el, data, theme, onSegmentClick) =>
      mount(
        el,
        data,
        theme,
        buildGanttOption,
        onSegmentClick
          ? (params: unknown) => {
              const seg = (params as { data?: { seg?: GanttSegment } })?.data?.seg;
              if (seg) onSegmentClick(seg);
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
    mountYearMonthlyBars: (el, data, theme) => mount(el, data, theme, buildYearMonthlyBarsOption),
    mountYearCalendar: (el, data, theme) =>
      mount(el, data, theme, (d, t) => buildCalendarHeatmapOption(d.year, d.calendarCells, d.maxDayMin, 16, true, t)),
    mountHabits: (el, data, theme) => mount(el, data, theme, buildHabitsOption),
  };
}
