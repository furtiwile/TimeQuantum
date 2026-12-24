import type {
  ChartTheme,
  DailyBarsData,
  GanttData,
  GanttSegment,
  WorkdayDriftData,
  YearOverviewData,
} from '../../domain/interfaces';
import { formatClockFromMinutes, formatDisplayDate, formatDisplayMonth, formatDurationMinutes, formatShortDate } from '../../domain/time';
import { baseTooltip, echarts, escapeHtml } from './chartCore';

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

export function buildGanttOption(data: GanttData, theme: ChartTheme): echarts.EChartsCoreOption {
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
      formatDurationMinutes(seg.durationSec / 60),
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
    grid: { top: 14, right: 14, bottom: 46, left: 40 },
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
        clip: true,
        renderItem: (
          params: { coordSys?: { x: number; y: number; width: number; height: number } },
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
          const rawWidth = Math.max(2, end[0] - start[0]);
          const cs = params.coordSys;
          const xLeft = cs ? Math.max(start[0], cs.x) : start[0];
          const xRight = cs ? Math.min(start[0] + rawWidth, cs.x + cs.width) : start[0] + rawWidth;
          const width = xRight - xLeft;
          if (width <= 0) return null;
          const yTop = start[1] - barHeight / 2;
          const rect = {
            type: 'rect',
            shape: { x: xLeft, y: yTop, width, height: barHeight, r: 3 },
            style: api.style(),
          };
          const kind = String(api.value(4));
          if ((kind !== 'work' && kind !== 'live') || width < 60) {
            return rect;
          }
          const rawTitle = String(api.value(5));
          const durationLabel = String(api.value(8));
          const text = width >= 120 ? `${rawTitle} · ${durationLabel}` : rawTitle;
          return {
            type: 'group',
            children: [
              rect,
              {
                type: 'text',
                silent: true,
                style: {
                  x: xLeft + 6,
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

export function buildDailyBarsOption(data: DailyBarsData, theme: ChartTheme): echarts.EChartsCoreOption {
  const showZoom = data.days.length > 10;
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
    legend: { type: 'scroll', bottom: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: theme.textMuted, fontSize: 11 } },
    grid: { top: 20, right: 20, bottom: showZoom ? 72 : 48, left: 48 },
    xAxis: { type: 'category', data: data.days.map(formatShortDate), axisLabel: { color: theme.textMuted }, axisLine: { lineStyle: { color: theme.divider } } },
    yAxis: { type: 'value', axisLabel: { color: theme.textMuted, formatter: (v: number) => formatDurationMinutes(v) }, splitLine: { lineStyle: { color: theme.divider } } },
    dataZoom: showZoom
      ? [
          { type: 'inside', xAxisIndex: 0 },
          { type: 'slider', xAxisIndex: 0, height: 18, bottom: 26, borderColor: theme.divider, textStyle: { color: theme.textMuted } },
        ]
      : undefined,
    series,
  };
}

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
        return v ? `<strong>${formatDisplayDate(v[0])}</strong><br/>${formatValue(v[1])}` : '';
      },
    },
    visualMap: {
      min: 0,
      max: maxVal,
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

export function buildWorkdayDriftOption(data: WorkdayDriftData, theme: ChartTheme): echarts.EChartsCoreOption {
  const markLines: Array<Record<string, unknown>> = [];
  if (data.startRefMin !== null) {
    markLines.push({
      yAxis: data.startRefMin,
      lineStyle: { color: theme.success, type: 'dashed', width: 1.5 },
      label: {
        color: theme.success,
        formatter: `${data.startRefLabel} ${formatClockFromMinutes(data.startRefMin)}`,
        position: 'insideEndTop',
        fontSize: 10,
      },
    });
  }
  if (data.endRefMin !== null) {
    markLines.push({
      yAxis: data.endRefMin,
      lineStyle: { color: theme.warning, type: 'dashed', width: 1.5 },
      label: {
        color: theme.warning,
        formatter: `${data.endRefLabel} ${formatClockFromMinutes(data.endRefMin)}`,
        position: 'insideEndBottom',
        fontSize: 10,
      },
    });
  }

  const allStarts = [...data.startMin];
  const allEnds = [...data.endMin];
  if (data.startRefMin !== null) allStarts.push(data.startRefMin);
  if (data.endRefMin !== null) allEnds.push(data.endRefMin);
  const yMin = Math.max(0, Math.floor((Math.min(...allStarts) - 45) / 60) * 60);
  const yMax = Math.ceil((Math.max(...allEnds) + 45) / 60) * 60;
  const rangeSpan = yMax - yMin;
  const interval = rangeSpan <= 240 ? 30 : rangeSpan <= 480 ? 60 : 120;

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
