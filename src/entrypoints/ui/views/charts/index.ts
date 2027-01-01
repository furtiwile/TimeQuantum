import type {
  AnalyticsResult,
  ChartAdapter,
  ChartHandle,
  GanttSegment,
  ThemeProvider,
} from '../../../../domain/interfaces';
import type { GroupByMode, HostSnapshot, VisualToggles } from '../../../../domain/types';
import { $ } from '../../core/dom';
import { HabitsViewActions, renderHabitsCard, updateHabitsCardInPlace } from '../habitsView';
import {
  fillBreakdownList,
  fillFocusRatioList,
  getLatestBreakdownSnapshot,
  setLatestBreakdownState,
  syncBreakdownMoreButton,
} from './breakdownCard';
import {
  getEstimateAccuracyMeta,
  groupByLabel,
  setCardMeta,
  structuralSignatureFromResult,
  updateChartCardHeaders,
} from './chartCardMeta';
import { renderChartGrid } from './chartGridBuilders';

export { structuralSignatureFromResult, type ThemeProvider };

/** Updates only groupBy-sensitive charts & Breakdown DOM in place — zero unmount or page flash. */
export function updateGroupByInPlace(
  mountedChartMap: Map<string, ChartHandle<any>>,
  res: AnalyticsResult,
  groupBy: GroupByMode,
  getTheme: ThemeProvider,
): void {
  setLatestBreakdownState(res, undefined, groupBy);
  const theme = getTheme();
  const modeLabel = groupByLabel(groupBy);
  const dailyTitle = document.getElementById('tiDailyBarsTitle');
  if (dailyTitle) dailyTitle.textContent = `Daily Focus (${modeLabel})`;

  document.querySelectorAll<HTMLButtonElement>('[data-group-mode]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.groupMode === groupBy));
  });

  const listEl = document.getElementById('tiBreakdownList');
  if (listEl) fillBreakdownList(listEl, res, getLatestBreakdownSnapshot(), groupBy);

  syncBreakdownMoreButton(
    document.getElementById('tiBreakdownMoreBtn') as HTMLButtonElement | null,
    res.charts.topTasks.items.length,
  );

  mountedChartMap.get('breakdownDonut')?.update(res.charts.topTasks, theme);
  mountedChartMap.get('dailyBars')?.update(res.charts.dailyBars, theme);
  mountedChartMap.get('estimateAccuracy')?.update(res.charts.estimateAccuracy, theme);
  mountedChartMap.get('gantt')?.update(res.charts.gantt, theme);

  const estMeta = getEstimateAccuracyMeta(res);
  setCardMeta('estimateAccuracy', undefined, estMeta.subtitle, estMeta.badge);
}

export function disposeCharts(mountedChartMap: Map<string, ChartHandle<any>>): void {
  for (const handle of mountedChartMap.values()) handle.dispose();
  mountedChartMap.clear();
}

export function updateMountedChartsInPlace(
  mountedChartMap: Map<string, ChartHandle<any>>,
  res: AnalyticsResult,
  snapshot: HostSnapshot | undefined,
  habitActions: HabitsViewActions | undefined,
  getTheme: ThemeProvider,
): void {
  setLatestBreakdownState(res, snapshot);
  const theme = getTheme();
  if (snapshot) updateChartCardHeaders(snapshot, res);
  const focusList = document.getElementById('tiFocusRatioList');
  if (focusList) fillFocusRatioList(focusList, res.charts.focusRatio, theme);
  const breakdownList = document.getElementById('tiBreakdownList');
  if (breakdownList) fillBreakdownList(breakdownList, res, getLatestBreakdownSnapshot());
  syncBreakdownMoreButton(
    document.getElementById('tiBreakdownMoreBtn') as HTMLButtonElement | null,
    res.charts.topTasks.items.length,
  );
  if (habitActions) updateHabitsCardInPlace(res, habitActions);
  if (mountedChartMap.size === 0) return;
  const dataByKey: Record<string, unknown> = {
    gantt: res.charts.gantt,
    dailyBars: res.charts.dailyBars,
    sessionHistogram: res.charts.sessionHistogram,
    breakHistogram: res.charts.breakHistogram,
    hourHeatmap: res.charts.hourHeatmap,
    monthCalendar: res.charts.monthCalendar,
    yearMonthlyBars: res.charts.yearOverview,
    yearCalendar: res.charts.yearOverview,
    focusRatio: res.charts.focusRatio,
    topTasks: res.charts.topTasks,
    breakdownDonut: res.charts.topTasks,
    weeklyTrend: res.charts.weeklyTrend,
    focusTrend: res.charts.focusTrend,
    fatigueCurve: res.charts.fatigueCurve,
    workdayDrift: res.charts.workdayDrift,
    estimateAccuracy: res.charts.estimateAccuracy,
    habits: res.charts.habits,
    habitsYear: res.charts.habits,
    habitsTrend: res.charts.habits,
    velocity: res.charts.velocity,
    tagTrend: res.charts.tagTrend,
    reschedule: res.charts.reschedule,
    goalHistory: res.charts.goalHistory,
    deviceBreakdown: res.charts.deviceBreakdown,
    planAdherence: res.charts.planAdherence,
  };
  for (const [key, handle] of mountedChartMap.entries()) {
    if (key in dataByKey) handle.update(dataByKey[key], theme);
  }
}

export function renderCharts(
  snapshot: HostSnapshot,
  res: AnalyticsResult,
  toggles: VisualToggles,
  chartAdapter: ChartAdapter,
  mountedChartMap: Map<string, ChartHandle<any>>,
  habitActions: HabitsViewActions,
  onGanttSegmentClick: (seg: GanttSegment, nativeEvent?: MouseEvent) => void,
  onChangeGroupBy: (mode: GroupByMode) => void,
  getTheme: ThemeProvider,
  onGanttEmptySlotClick?: (dayKey: string, clickedMin: number) => void,
  onAddActivityEntry?: () => void,
): void {
  disposeCharts(mountedChartMap);
  const host = $('tiCharts');
  if (snapshot.prefs.activeTab === 'activity') {
    host.classList.add('hidden');
    host.replaceChildren();
    return;
  }
  host.classList.remove('hidden');
  setLatestBreakdownState(res, snapshot);
  const theme = getTheme();

  if (snapshot.prefs.activeTab === 'habits') {
    const frag = document.createDocumentFragment();
    const pendingMounts: Array<() => void> = [];
    renderHabitsCard(frag, snapshot, res, theme, chartAdapter, mountedChartMap, habitActions, true, pendingMounts);
    host.replaceChildren(frag);
    for (const mount of pendingMounts) mount();
    return;
  }

  renderChartGrid(
    host,
    snapshot,
    res,
    toggles,
    theme,
    chartAdapter,
    mountedChartMap,
    habitActions,
    onGanttSegmentClick,
    onGanttEmptySlotClick,
    onAddActivityEntry,
    onChangeGroupBy,
  );
}
