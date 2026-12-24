import * as echarts from 'echarts/core';
import { BarChart, CustomChart, HeatmapChart, LineChart, PieChart } from 'echarts/charts';
import {
  CalendarComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { ChartHandle, ChartTheme } from '../../domain/interfaces';
import { formatDurationMinutes } from '../../domain/time';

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
  TitleComponent,
  CalendarComponent,
  VisualMapComponent,
  DataZoomComponent,
  CanvasRenderer,
]);

export { echarts };

export interface ChartRenderOptions {
  disableAnimations: boolean;
  capDpr: boolean;
  lazyMount: boolean;
}

export const DEFAULT_RENDER_OPTIONS: ChartRenderOptions = {
  disableAnimations: false,
  capDpr: false,
  lazyMount: false,
};

export interface DonutSlice {
  name: string;
  value: number;
  itemStyle: { color: string };
}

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

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function baseTooltip(theme: ChartTheme) {
  return {
    backgroundColor: theme.isDark ? '#27272a' : '#ffffff',
    borderColor: theme.divider,
    textStyle: { color: theme.text, fontFamily: theme.fontFamily, fontSize: 12 },
  };
}

function fastHash(value: unknown, seed = 2166136261): number {
  let h = seed >>> 0;
  const mix = (n: number) => {
    h ^= n & 0xff;
    h = Math.imul(h, 16777619) >>> 0;
  };
  const mixStr = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    mix(0);
  };

  if (value === null || value === undefined) {
    mix(value === null ? 1 : 2);
  } else if (typeof value === 'number') {
    mixStr(String(value));
  } else if (typeof value === 'boolean') {
    mix(value ? 3 : 4);
  } else if (typeof value === 'string') {
    mixStr(value);
  } else if (Array.isArray(value)) {
    mix(value.length);
    for (let i = 0; i < value.length; i++) {
      h = fastHash(value[i], h);
    }
  } else if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);
    mix(keys.length);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      mixStr(k);
      h = fastHash((value as Record<string, unknown>)[k], h);
    }
  }
  return h >>> 0;
}

export function chartKey(data: unknown, theme: ChartTheme): string {
  const themeTag = `${theme.isDark ? 1 : 0}|${theme.bg}|${theme.cardBg}|${theme.text}|${theme.primary}`;
  return `${fastHash(data).toString(36)}:${themeTag}`;
}

export function buildDonutOption(
  slices: DonutSlice[],
  titleText: string,
  subtext: string,
  theme: ChartTheme,
): echarts.EChartsCoreOption {
  const hasData = slices.some((s) => s.value > 0);
  const gapAngle = hasData && slices.length > 1 ? 2 : 0;

  return {
    animationDuration: 200,
    textStyle: { fontFamily: theme.fontFamily, color: theme.text },
    title: {
      text: titleText,
      subtext,
      left: 'center',
      top: 'center',
      itemGap: 4,
      textStyle: { color: theme.text, fontSize: 18, fontWeight: 600, fontFamily: theme.fontFamily },
      subtextStyle: { color: theme.textMuted, fontSize: 11, fontFamily: theme.fontFamily },
    },
    tooltip: {
      ...baseTooltip(theme),
      trigger: 'item',
      formatter: (p: { name?: string; value?: number; percent?: number }) => {
        if (!p.name || p.name === 'No data') return '';
        return `<strong>${escapeHtml(p.name)}</strong><br/>${formatDurationMinutes(Number(p.value) || 0)} (${p.percent ?? 0}%)`;
      },
    },
    series: [
      {
        type: 'pie',
        radius: ['62%', '86%'],
        center: ['50%', '50%'],
        startAngle: 90,
        padAngle: gapAngle,
        avoidLabelOverlap: false,
        label: { show: false },
        labelLine: { show: false },
        itemStyle: { borderWidth: 0 },
        data: hasData ? slices : [{ name: 'No data', value: 1, itemStyle: { color: theme.divider } }],
      },
    ],
  };
}

export function createManagedChart<T>(
  el: HTMLElement,
  initialData: T,
  initialTheme: ChartTheme,
  buildOption: (data: T, theme: ChartTheme) => echarts.EChartsCoreOption,
  getIdleHoverRefreshMs: () => number,
  getRenderOptions: () => ChartRenderOptions,
  onClick?: (params: unknown, data: T) => void,
  onZrClick?: (instance: echarts.ECharts, data: T, offsetX: number, offsetY: number) => void,
): ChartHandle<T> {
  let instance: echarts.ECharts | null = null;
  let lastKey = '';
  let isHovered = false;
  let lastPointerMoveAt = 0;
  let pending: { data: T; theme: ChartTheme; key: string } | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let resizeRaf: number | null = null;
  let intersectionObserver: IntersectionObserver | null = null;
  let disposed = false;
  let currentData: T = initialData;
  let currentTheme: ChartTheme = initialTheme;

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const applyImmediate = (data: T, theme: ChartTheme, key: string, animate: boolean) => {
    if (!instance) {
      pending = { data, theme, key };
      return;
    }
    const opt = buildOption(data, theme);
    if (!animate || getRenderOptions().disableAnimations) {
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
    if (!isHovered || !pending || idleMs <= 0 || !instance) return;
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

  const mountInstance = () => {
    if (disposed || instance) return;
    const opts = getRenderOptions();
    const inst = echarts.init(el, undefined, {
      renderer: 'canvas',
      devicePixelRatio: opts.capDpr ? 1 : undefined,
    });
    instance = inst;
    const targetData = pending ? pending.data : currentData;
    const targetTheme = pending ? pending.theme : currentTheme;
    const targetKey = pending ? pending.key : chartKey(targetData, targetTheme);
    applyImmediate(targetData, targetTheme, targetKey, !opts.disableAnimations);

    if (onClick) {
      inst.on('click', (params: unknown) => onClick(params, currentData));
    }
    if (onZrClick) {
      inst.getZr().on('click', (evt: { target?: unknown; offsetX: number; offsetY: number }) => {
        if (evt.target) return;
        onZrClick(inst, currentData, evt.offsetX, evt.offsetY);
      });
    }
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (resizeRaf !== null) return;
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = null;
          if (!disposed) inst.resize();
        });
      });
      resizeObserver.observe(el);
    }
  };

  if (getRenderOptions().lazyMount && typeof IntersectionObserver !== 'undefined') {
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          intersectionObserver?.disconnect();
          intersectionObserver = null;
          mountInstance();
        }
      },
      { rootMargin: '250px' },
    );
    intersectionObserver.observe(el);
  } else {
    mountInstance();
  }

  return {
    update: (data: T, theme: ChartTheme) => {
      currentData = data;
      currentTheme = theme;
      const key = chartKey(data, theme);
      if (!instance) {
        pending = { data, theme, key };
        return;
      }
      if (key === lastKey) return;
      const idleMs = getIdleHoverRefreshMs();
      if (isHovered && (idleMs <= 0 || Date.now() - lastPointerMoveAt < idleMs)) {
        pending = { data, theme, key };
        scheduleIdleFlush();
        return;
      }
      applyImmediate(data, theme, key, false);
    },
    resize: () => instance?.resize(),
    dispose: () => {
      disposed = true;
      clearIdleTimer();
      intersectionObserver?.disconnect();
      intersectionObserver = null;
      if (instance && onClick) instance.off('click', onClick);
      el.removeEventListener('pointerenter', onPointerEnter);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerleave', onPointerLeave);
      if (resizeRaf !== null) {
        cancelAnimationFrame(resizeRaf);
        resizeRaf = null;
      }
      resizeObserver?.disconnect();
      resizeObserver = null;
      instance?.dispose();
      instance = null;
    },
  };
}
