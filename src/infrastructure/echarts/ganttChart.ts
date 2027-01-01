import type { ChartTheme, GanttData, GanttSegment } from '../../domain/interfaces';
import { formatClockFromMinutes, formatDurationMinutes, formatShortDate } from '../../domain/time';
import { baseTooltip, echarts, escapeHtml } from './chartCore';

const GANTT_KIND_LABELS: Record<GanttSegment['kind'], string> = {
  work: 'Work',
  live: 'Live',
  break: 'Break',
  idle: 'Idle',
};

interface StripePattern {
  image: HTMLCanvasElement;
  repeat: 'repeat';
}

const MAX_STRIPE_PATTERNS = 64;
const stripePatternCache = new Map<string, StripePattern>();
const MAX_RGBA_CACHE = 256;
const rgbaCache = new Map<string, string>();
const MAX_LUM_CACHE = 256;
const luminanceCache = new Map<string, number>();

function parseHexRgb(color: string): [number, number, number] | null {
  const hex = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!hex) return null;
  const full = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1];
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function relativeLuminance(color: string): number | null {
  const cached = luminanceCache.get(color);
  if (cached !== undefined) return cached;
  const rgb = parseHexRgb(color);
  if (!rgb) return null;
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const lum = 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  if (luminanceCache.size >= MAX_LUM_CACHE) {
    const oldest = luminanceCache.keys().next().value;
    if (oldest !== undefined) luminanceCache.delete(oldest);
  }
  luminanceCache.set(color, lum);
  return lum;
}

function colorWithAlpha(color: string, alpha: number): string {
  const key = `${color}|${alpha}`;
  const cached = rgbaCache.get(key);
  if (cached !== undefined) return cached;
  const rgb = parseHexRgb(color);
  if (!rgb) return color;
  const result = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
  if (rgbaCache.size >= MAX_RGBA_CACHE) {
    const oldest = rgbaCache.keys().next().value;
    if (oldest !== undefined) rgbaCache.delete(oldest);
  }
  rgbaCache.set(key, result);
  return result;
}

/** Returns a cached diagonal stripe canvas pattern for non-working Gantt blocks. */
function getStripePattern(baseColor: string, isDark: boolean): StripePattern | string {
  if (typeof document === 'undefined') return baseColor;
  const key = `${baseColor}|${isDark ? 'd' : 'l'}`;
  let pattern = stripePatternCache.get(key);
  if (!pattern) {
    if (stripePatternCache.size >= MAX_STRIPE_PATTERNS) {
      const oldest = stripePatternCache.keys().next().value;
      if (oldest !== undefined) stripePatternCache.delete(oldest);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 10;
    canvas.height = 10;
    const ctx = canvas.getContext('2d');
    if (!ctx) return baseColor;
    ctx.fillStyle = baseColor;
    ctx.fillRect(0, 0, 10, 10);
    ctx.strokeStyle = isDark ? 'rgba(0,0,0,0.34)' : 'rgba(255,255,255,0.42)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-2, 10);
    ctx.lineTo(10, -2);
    ctx.moveTo(0, 12);
    ctx.lineTo(12, 0);
    ctx.stroke();
    pattern = { image: canvas, repeat: 'repeat' };
    stripePatternCache.set(key, pattern);
  }
  return pattern;
}

function ganttItemStyle(seg: GanttSegment, theme: ChartTheme, nonWorkStyle: 'stripes' | 'hollow') {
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
  if (seg.isNonWork) {
    if (nonWorkStyle === 'hollow') {
      return {
        color: colorWithAlpha(seg.color, theme.isDark ? 0.18 : 0.14),
        borderColor: seg.kind === 'live' ? theme.text : seg.color,
        borderWidth: 1.8,
      };
    }
    return {
      color: getStripePattern(seg.color, theme.isDark),
      opacity: 0.88,
      borderColor: seg.kind === 'live' ? theme.text : colorWithAlpha(seg.color, 0.7),
      borderWidth: seg.kind === 'live' ? 1.5 : 1,
    };
  }
  return {
    color: seg.color,
    borderColor: seg.kind === 'live' ? theme.text : 'transparent',
    borderWidth: seg.kind === 'live' ? 1.5 : 0,
  };
}

export function buildGanttOption(data: GanttData, theme: ChartTheme): echarts.EChartsCoreOption {
  const rowCount = data.rows.length;
  const yLabels = new Array<string>(rowCount);
  for (let i = 0; i < rowCount; i++) {
    yLabels[i] = formatShortDate(data.rows[rowCount - 1 - i]);
  }
  const nonWorkStyle = data.nonWorkStyle || 'stripes';
  const segCount = data.segments.length;
  const seriesData = new Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const seg = data.segments[i];
    seriesData[i] = {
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
        seg.isNonWork ? 1 : 0,
        seg.sessionKey ? 1 : 0,
      ],
      seg,
      itemStyle: ganttItemStyle(seg, theme, nonWorkStyle),
    };
  }
  const minMinute = Number.isFinite(data.minMinute) ? data.minMinute : 0;
  const maxMinute = Number.isFinite(data.maxMinute) && data.maxMinute > minMinute ? data.maxMinute : minMinute + 60;

  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'item',
      formatter: (params: { value?: Array<number | string> }) => {
        const v = params.value;
        if (!v) return '';
        const kind = String(v[4]) as GanttSegment['kind'];
        const kindLabel = GANTT_KIND_LABELS[kind] || 'Work';
        const nonWorkSuffix = v[9] ? ' · Non-Working' : '';
        const hasNotes = Boolean(v[7]);
        const isStored = Boolean(v[10]);
        const titleText = kind === 'live' ? `${String(v[5])} (live)` : String(v[5]);
        const parentLine = v[6] ? `<div style="opacity:0.75;font-size:11px">${escapeHtml(String(v[6]))} →</div>` : '';
        let hint = '';
        if (kind === 'work') {
          hint = hasNotes ? 'Click to edit · Shift+click for notes' : 'Click to edit';
        } else if (kind === 'break') {
          hint = isStored ? 'Click to edit break' : 'Click to fill or convert gap';
        } else if (kind === 'idle') {
          hint = 'Click to recover or delete idle';
        } else if (kind === 'live') {
          hint = hasNotes ? 'Active timer · Click to view notes' : 'Active timer (stop in SP to edit)';
        }
        const hintLine = hint ? `<div style="opacity:0.8;font-size:11px;margin-top:2px">${hint}</div>` : '';
        return (
          `${parentLine}<strong>${escapeHtml(titleText)}</strong><br/>` +
          `${kindLabel}${nonWorkSuffix} · ${formatClockFromMinutes(Number(v[1]))}–${formatClockFromMinutes(Number(v[2]))} ` +
          `(${escapeHtml(String(v[8]))})${hintLine}`
        );
      },
    },
    grid: { top: 14, right: 14, bottom: 46, left: 48 },
    xAxis: {
      type: 'value',
      min: minMinute,
      max: maxMinute,
      interval: 60,
      axisLabel: { color: theme.textMuted, formatter: (val: number) => formatClockFromMinutes(val) },
      splitLine: { lineStyle: { color: theme.divider } },
    },
    yAxis: {
      type: 'category',
      data: yLabels,
      axisLabel: { color: theme.textMuted },
      axisLine: { lineStyle: { color: theme.divider } },
    },
    dataZoom: [
      { type: 'inside', xAxisIndex: 0, filterMode: 'none', zoomOnMouseWheel: 'shift' },
      {
        type: 'slider',
        xAxisIndex: 0,
        filterMode: 'none',
        height: 18,
        bottom: 8,
        borderColor: theme.divider,
        textStyle: { color: theme.textMuted },
        labelFormatter: (val: number) => formatClockFromMinutes(Math.round(val)),
      },
    ],
    series: [
      {
        type: 'custom',
        clip: true,
        renderItem: (
          params: { dataIndex?: number; coordSys?: { x: number; y: number; width: number; height: number } },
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
          if (!Number.isFinite(start[0]) || !Number.isFinite(end[0]) || !Number.isFinite(start[1])) return null;
          const slotH = Number(api.size([0, 1])[1]);
          const barHeight = Math.min(34, Math.max(12, (Number.isFinite(slotH) ? slotH : 28) * 0.62));
          const rawWidth = Math.max(2, end[0] - start[0]);
          const cs = params.coordSys;
          const xLeft = cs ? Math.max(start[0], cs.x) : start[0];
          const xRight = cs ? Math.min(start[0] + rawWidth, cs.x + cs.width) : start[0] + rawWidth;
          const width = xRight - xLeft;
          if (width <= 0) return null;
          const yTop = start[1] - barHeight / 2;
          const kind = String(api.value(4));
          const hasNotes = Boolean(api.value(7));
          const cursor = kind === 'live' && !hasNotes ? 'default' : 'pointer';
          const leftClipped = Boolean(cs && start[0] < cs.x);
          const rightClipped = Boolean(cs && start[0] + rawWidth > cs.x + cs.width);
          const r = Math.min(3, width / 2);
          const rect = {
            type: 'rect',
            cursor,
            shape: {
              x: xLeft,
              y: yTop,
              width,
              height: barHeight,
              r: [leftClipped ? 0 : r, rightClipped ? 0 : r, rightClipped ? 0 : r, leftClipped ? 0 : r],
            },
            style: api.style(),
          };
          if ((kind !== 'work' && kind !== 'live') || width < 60) {
            return rect;
          }
          const rawTitle = String(api.value(5));
          const displayTitle = kind === 'live' ? `${rawTitle} (live)` : rawTitle;
          const durationLabel = String(api.value(8));
          const isNonWork = Boolean(api.value(9));
          const text = width >= 120 ? `${displayTitle} · ${durationLabel}` : displayTitle;
          const segColor =
            typeof params.dataIndex === 'number' ? data.segments[params.dataIndex]?.color : undefined;
          let textFill = '#ffffff';
          if (nonWorkStyle === 'hollow' && isNonWork) {
            textFill = theme.text;
          } else if (segColor) {
            const lum = relativeLuminance(segColor);
            if (lum !== null && lum > 0.45) textFill = '#0f172a';
          }
          const isStripedNonWork = isNonWork && nonWorkStyle !== 'hollow';
          const textStyle: Record<string, unknown> = {
            x: xLeft + 6,
            y: start[1],
            text,
            fill: textFill,
            textVerticalAlign: 'middle',
            fontSize: 11,
            fontWeight: 500,
            fontFamily: theme.fontFamily,
            width: Math.max(0, width - 12),
            overflow: 'truncate',
            ellipsis: '…',
          };
          if (isStripedNonWork) {
            textStyle.stroke = textFill === '#0f172a' ? 'rgba(255,255,255,0.6)' : 'rgba(0,0,0,0.45)';
            textStyle.lineWidth = 2;
            textStyle.lineJoin = 'round';
          }
          return {
            type: 'group',
            cursor,
            children: [
              rect,
              {
                type: 'text',
                silent: true,
                style: textStyle,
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
