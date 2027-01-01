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
  VisualMapContinuousComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { ChartHandle, ChartTheme } from '../../domain/interfaces';
import { hashValue64 } from '../../domain/hash';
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
  VisualMapContinuousComponent,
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
    (isDarkFlag === '' &&
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches));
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
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function baseTooltip(theme: ChartTheme) {
  return {
    backgroundColor: theme.isDark ? '#27272a' : '#ffffff',
    borderColor: theme.divider,
    textStyle: { color: theme.text, fontFamily: theme.fontFamily, fontSize: 12 },
  };
}

const themeTagCache = new WeakMap<ChartTheme, string>();

export function serializeChartTheme(theme: ChartTheme): string {
  return [
    theme.isDark ? 1 : 0,
    theme.bg,
    theme.cardBg,
    theme.text,
    theme.textMuted,
    theme.divider,
    theme.primary,
    theme.success,
    theme.warning,
    theme.danger,
    theme.fontFamily,
  ].join('|');
}

export function chartKey(data: unknown, theme: ChartTheme): string {
  let themeTag = themeTagCache.get(theme);
  if (themeTag === undefined) {
    themeTag = serializeChartTheme(theme);
    themeTagCache.set(theme, themeTag);
  }
  return `${hashValue64(data)}:${themeTag}`;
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
        const rawVal = Number(p.value);
        const safeVal = Number.isFinite(rawVal) ? rawVal : 0;
        const safePct = typeof p.percent === 'number' && Number.isFinite(p.percent) ? p.percent : 0;
        return `<strong>${escapeHtml(p.name)}</strong><br/>${formatDurationMinutes(safeVal)} (${safePct}%)`;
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

const MAX_MOUNTS_PER_FRAME = 2;
const mountQueue: Array<() => void> = [];
let mountQueueRaf: number | null = null;

function flushMountQueue(): void {
  mountQueueRaf = null;
  const batch = mountQueue.splice(0, MAX_MOUNTS_PER_FRAME);
  try {
    for (const run of batch) {
      try {
        run();
      } catch {
        // Keep remaining queued mounts running if one chart throws.
      }
    }
  } finally {
    if (mountQueue.length > 0 && typeof requestAnimationFrame === 'function') {
      mountQueueRaf = requestAnimationFrame(flushMountQueue);
    }
  }
}

/** Queues a below-the-fold chart mount onto a shared rAF batch queue and returns a cancel handle. */
function enqueueMount(run: () => void): () => void {
  mountQueue.push(run);
  if (mountQueueRaf === null) {
    mountQueueRaf = requestAnimationFrame(flushMountQueue);
  }
  return () => {
    const idx = mountQueue.indexOf(run);
    if (idx !== -1) mountQueue.splice(idx, 1);
    if (mountQueue.length === 0 && mountQueueRaf !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(mountQueueRaf);
      }
      mountQueueRaf = null;
    }
  };
}

function isBelowInitialFold(el: HTMLElement): boolean {
  if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') return false;
  const rect = el.getBoundingClientRect?.();
  return Boolean(rect && rect.height > 0 && rect.top > window.innerHeight);
}

function applyPreservedState(
  nextOpt: echarts.EChartsCoreOption,
  prevOpt: Record<string, unknown> | undefined,
): void {
  if (!prevOpt) return;
  const opt = nextOpt as Record<string, unknown>;

  // Preserve legend.selected filtered to series present in the next option.
  const nextLegend = opt.legend;
  const prevLegendRaw = prevOpt.legend;
  const prevLegend = Array.isArray(prevLegendRaw) ? prevLegendRaw[0] : prevLegendRaw;
  if (
    nextLegend &&
    !Array.isArray(nextLegend) &&
    typeof nextLegend === 'object' &&
    prevLegend &&
    typeof prevLegend === 'object'
  ) {
    const prevSelected = (prevLegend as Record<string, unknown>).selected;
    if (prevSelected && typeof prevSelected === 'object' && !Array.isArray(prevSelected)) {
      const seriesNames = new Set<string>();
      if (Array.isArray(opt.series)) {
        for (const s of opt.series) {
          if (s && typeof s === 'object' && typeof (s as Record<string, unknown>).name === 'string') {
            seriesNames.add((s as Record<string, unknown>).name as string);
          }
        }
      }
      const filtered: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(prevSelected as Record<string, unknown>)) {
        if (seriesNames.size === 0 || seriesNames.has(k)) {
          filtered[k] = v;
        }
      }
      if (Object.keys(filtered).length > 0) {
        const legendObj = nextLegend as Record<string, unknown>;
        const nextSelected = legendObj.selected;
        legendObj.selected =
          nextSelected && typeof nextSelected === 'object' && !Array.isArray(nextSelected)
            ? { ...filtered, ...(nextSelected as Record<string, unknown>) }
            : filtered;
      }
    }
  }

  // Preserve dataZoom start/end when axis type and domain/count match.
  const nextDz = opt.dataZoom;
  const prevDz = prevOpt.dataZoom;
  if (Array.isArray(nextDz) && Array.isArray(prevDz) && nextDz.length > 0 && nextDz.length === prevDz.length) {
    const prevXaRaw = Array.isArray(prevOpt.xAxis) ? prevOpt.xAxis[0] : prevOpt.xAxis;
    const nextXaRaw = Array.isArray(opt.xAxis) ? opt.xAxis[0] : opt.xAxis;
    const prevXa = prevXaRaw && typeof prevXaRaw === 'object' ? (prevXaRaw as Record<string, unknown>) : null;
    const nextXa = nextXaRaw && typeof nextXaRaw === 'object' ? (nextXaRaw as Record<string, unknown>) : null;
    const sameAxis =
      prevXa !== null &&
      nextXa !== null &&
      prevXa.type === nextXa.type &&
      ((prevXa.type === 'category' &&
        Array.isArray(prevXa.data) &&
        Array.isArray(nextXa.data) &&
        prevXa.data.length === nextXa.data.length) ||
        (prevXa.type === 'value' && prevXa.min === nextXa.min && prevXa.max === nextXa.max));
    if (sameAxis) {
      for (let i = 0; i < nextDz.length; i++) {
        const p = prevDz[i] as Record<string, unknown> | undefined;
        const n = nextDz[i] as Record<string, unknown> | undefined;
        if (!p || !n || p.type !== n.type) continue;
        if (typeof p.start === 'number' && Number.isFinite(p.start)) n.start = p.start;
        if (typeof p.end === 'number' && Number.isFinite(p.end)) n.end = p.end;
      }
    }
  }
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
  selectKey?: (data: T) => unknown,
): ChartHandle<T> {
  const useLazyMount = getRenderOptions().lazyMount && typeof IntersectionObserver !== 'undefined';
  let instance: echarts.ECharts | null = null;
  let lastKey = '';
  let lastW = 0;
  let lastH = 0;
  let isHovered = false;
  let isIntersecting = !useLazyMount;
  let pointerMoveAttached = false;
  let lastPointerMoveAt = 0;
  let pending: { data: T; theme: ChartTheme; key: string } | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let deferredResizeObserver: ResizeObserver | null = null;
  let resizeRaf: number | null = null;
  let intersectionObserver: IntersectionObserver | null = null;
  let cancelQueuedMount: (() => void) | null = null;
  let disposed = false;
  let currentData: T = initialData;
  let currentTheme: ChartTheme = initialTheme;

  const computeKey = (data: T, theme: ChartTheme): string =>
    chartKey(selectKey ? selectKey(data) : data, theme);

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const onPointerMove = () => {
    lastPointerMoveAt = Date.now();
    if (pending && idleTimer === null) scheduleIdleFlush();
  };

  const syncPointerMoveListener = () => {
    const shouldAttach = !disposed && isHovered && pending !== null && getIdleHoverRefreshMs() > 0;
    if (shouldAttach === pointerMoveAttached) return;
    pointerMoveAttached = shouldAttach;
    if (shouldAttach) {
      el.addEventListener('pointermove', onPointerMove, { passive: true });
    } else {
      el.removeEventListener('pointermove', onPointerMove);
    }
  };

  const applyImmediate = (data: T, theme: ChartTheme, key: string, animate: boolean) => {
    if (!instance || !isIntersecting) {
      pending = { data, theme, key };
      syncPointerMoveListener();
      return;
    }
    const prevOpt =
      lastKey !== '' && typeof instance.getOption === 'function'
        ? (instance.getOption() as Record<string, unknown> | undefined)
        : undefined;
    const opt = buildOption(data, theme);
    applyPreservedState(opt, prevOpt);
    if (!animate || getRenderOptions().disableAnimations) {
      opt.animation = false;
      opt.animationDuration = 0;
      opt.animationDurationUpdate = 0;
    }
    instance.setOption(opt, { notMerge: true });
    lastKey = key;
    pending = null;
    clearIdleTimer();
    syncPointerMoveListener();
  };

  const scheduleIdleFlush = () => {
    const idleMs = getIdleHoverRefreshMs();
    if (!isHovered || !pending || !isIntersecting || idleMs <= 0 || !instance) return;
    if (idleTimer !== null) return;
    const remaining = Math.max(0, idleMs - (Date.now() - lastPointerMoveAt));
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!isHovered || !pending || !isIntersecting || !instance) return;
      const waited = Date.now() - lastPointerMoveAt;
      if (waited < idleMs) {
        scheduleIdleFlush();
        return;
      }
      applyImmediate(pending.data, pending.theme, pending.key, false);
    }, remaining);
  };

  const onPointerEnter = () => {
    isHovered = true;
    lastPointerMoveAt = Date.now();
    syncPointerMoveListener();
    if (pending) scheduleIdleFlush();
  };
  const onPointerLeave = () => {
    isHovered = false;
    clearIdleTimer();
    if (pending && isIntersecting) applyImmediate(pending.data, pending.theme, pending.key, false);
    syncPointerMoveListener();
  };
  const onWindowBlur = () => {
    if (!isHovered) return;
    isHovered = false;
    clearIdleTimer();
    if (pending && isIntersecting && instance && (typeof document === 'undefined' || !document.hidden)) {
      applyImmediate(pending.data, pending.theme, pending.key, false);
    }
    syncPointerMoveListener();
  };
  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.hidden) {
      isHovered = false;
      clearIdleTimer();
      syncPointerMoveListener();
    }
  };

  el.addEventListener('pointerenter', onPointerEnter, { passive: true });
  el.addEventListener('pointerleave', onPointerLeave, { passive: true });
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('blur', onWindowBlur);
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  const mountInstance = () => {
    if (disposed || instance) return;
    if (typeof ResizeObserver !== 'undefined' && (el.clientWidth === 0 || el.clientHeight === 0)) {
      if (!deferredResizeObserver) {
        deferredResizeObserver = new ResizeObserver(() => {
          if (disposed || instance) {
            deferredResizeObserver?.disconnect();
            deferredResizeObserver = null;
            return;
          }
          if (el.clientWidth > 0 && el.clientHeight > 0 && isIntersecting) {
            deferredResizeObserver?.disconnect();
            deferredResizeObserver = null;
            mountInstance();
          }
        });
        deferredResizeObserver.observe(el);
      }
      return;
    }
    deferredResizeObserver?.disconnect();
    deferredResizeObserver = null;

    const opts = getRenderOptions();
    const inst = echarts.init(el, undefined, {
      renderer: 'canvas',
      devicePixelRatio: opts.capDpr ? 1 : undefined,
    });
    instance = inst;
    lastW = el.clientWidth;
    lastH = el.clientHeight;
    const targetData = pending ? pending.data : currentData;
    const targetTheme = pending ? pending.theme : currentTheme;
    const targetKey = pending ? pending.key : computeKey(targetData, targetTheme);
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
          const w = el.clientWidth;
          const h = el.clientHeight;
          if (!disposed && w > 0 && h > 0 && (w !== lastW || h !== lastH)) {
            lastW = w;
            lastH = h;
            inst.resize();
          }
        });
      });
      resizeObserver.observe(el);
    }
  };

  if (useLazyMount) {
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        if (disposed) return;
        const latest = entries[entries.length - 1];
        if (!latest) return;
        isIntersecting = latest.isIntersecting;
        if (!isIntersecting) return;
        if (!instance) {
          mountInstance();
        } else if (pending) {
          applyImmediate(pending.data, pending.theme, pending.key, false);
        }
      },
      { rootMargin: '250px' },
    );
    intersectionObserver.observe(el);
  } else if (isBelowInitialFold(el)) {
    cancelQueuedMount = enqueueMount(() => {
      cancelQueuedMount = null;
      mountInstance();
    });
  } else {
    mountInstance();
  }

  return {
    update: (data: T, theme: ChartTheme) => {
      currentData = data;
      currentTheme = theme;
      const key = computeKey(data, theme);
      if (!instance) {
        pending = { data, theme, key };
        syncPointerMoveListener();
        return;
      }
      if (key === lastKey) {
        pending = null;
        clearIdleTimer();
        syncPointerMoveListener();
        return;
      }
      if (!isIntersecting) {
        pending = { data, theme, key };
        clearIdleTimer();
        syncPointerMoveListener();
        return;
      }
      const idleMs = getIdleHoverRefreshMs();
      if (isHovered && (idleMs <= 0 || Date.now() - lastPointerMoveAt < idleMs)) {
        pending = { data, theme, key };
        syncPointerMoveListener();
        scheduleIdleFlush();
        return;
      }
      applyImmediate(data, theme, key, false);
    },
    resize: () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!disposed && instance && w > 0 && h > 0) {
        lastW = w;
        lastH = h;
        instance.resize();
      }
    },
    dispose: () => {
      disposed = true;
      pending = null;
      clearIdleTimer();
      syncPointerMoveListener();
      cancelQueuedMount?.();
      cancelQueuedMount = null;
      intersectionObserver?.disconnect();
      intersectionObserver = null;
      deferredResizeObserver?.disconnect();
      deferredResizeObserver = null;
      el.removeEventListener('pointerenter', onPointerEnter);
      el.removeEventListener('pointerleave', onPointerLeave);
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('blur', onWindowBlur);
      }
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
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
