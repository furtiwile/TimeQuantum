import type { AnalyticsResult, ChartAdapter, ChartHandle, ChartTheme, GanttSegment } from '../../../../domain/interfaces';
import type { GroupByMode, HostSnapshot, VisualToggles } from '../../../../domain/types';
import { el, iconEl } from '../../core/dom';
import { HabitsViewActions, renderHabitsCard } from '../habitsView';
import { fillFocusRatioList, renderBreakdownCard } from './breakdownCard';
import {
  getBreakHistogramMeta,
  getDailyBarsMeta,
  getEstimateAccuracyMeta,
  getFatigueCurveMeta,
  getFocusRatioMeta,
  getFocusTrendMeta,
  getGanttMeta,
  getGoalHistoryMeta,
  getHourHeatmapMeta,
  getMonthCalendarMeta,
  getPlanAdherenceMeta,
  getRescheduleMeta,
  getSessionHistogramMeta,
  getVelocityMeta,
  getWeeklyTrendMeta,
  getWorkdayDriftMeta,
  getYearCalendarMeta,
  getYearMonthlyBarsMeta,
} from './chartCardMeta';

function makeChartCard(
  host: HTMLElement | DocumentFragment,
  title: string,
  spanCls: string,
  boxCls: string,
  badge?: string,
  subtitle?: string,
  metaKey?: string,
  extraHeadAction?: HTMLElement,
): HTMLElement {
  const card = el('div', `card ${spanCls}`);
  const head = el('div', 'ti-card-head');
  const titleGroup = el('div', 'ti-card-title-group');
  const titleEl = el('h2', '', title);
  if (metaKey) titleEl.dataset.cardTitle = metaKey;
  titleGroup.append(titleEl);
  if (subtitle || metaKey) {
    const subEl = el('div', 'ti-card-sub', subtitle || '');
    if (metaKey) subEl.dataset.cardSub = metaKey;
    if (!subtitle) subEl.classList.add('hidden');
    titleGroup.append(subEl);
  }
  head.append(titleGroup);
  if (badge || metaKey || extraHeadAction) {
    const badgeEl = badge || metaKey ? el('span', 'chip text-sm', badge || '') : null;
    if (badgeEl && metaKey) badgeEl.dataset.cardBadge = metaKey;
    if (badgeEl && !badge) badgeEl.classList.add('hidden');
    if (extraHeadAction) {
      const actions = el('div', 'ti-card-head-actions');
      if (badgeEl) actions.append(badgeEl);
      actions.append(extraHeadAction);
      head.append(actions);
    } else if (badgeEl) {
      head.append(badgeEl);
    }
  }
  const box = el('div', `ti-chart-box ${boxCls}`);
  card.append(head, box);
  host.append(card);
  return box;
}

/** Builds and mounts all enabled dashboard chart cards into `host` in a single DOM commit. */
export function renderChartGrid(
  host: HTMLElement,
  snapshot: HostSnapshot,
  res: AnalyticsResult,
  toggles: VisualToggles,
  theme: ChartTheme,
  chartAdapter: ChartAdapter,
  mountedChartMap: Map<string, ChartHandle<any>>,
  habitActions: HabitsViewActions,
  onGanttSegmentClick: (seg: GanttSegment, nativeEvent?: MouseEvent) => void,
  onGanttEmptySlotClick: ((dayKey: string, clickedMin: number) => void) | undefined,
  onAddActivityEntry: (() => void) | undefined,
  onChangeGroupBy: (mode: GroupByMode) => void,
): void {
  const frag = document.createDocumentFragment();
  const pendingMounts: Array<() => void> = [];
  const queueMount = (fn: () => void) => pendingMounts.push(fn);

  if (toggles.showChartGantt) {
    const meta = getGanttMeta(snapshot, res);
    let addBtn: HTMLButtonElement | undefined;
    if (onAddActivityEntry) {
      addBtn = el('button', 'ti-pill-btn ti-gantt-add-btn');
      addBtn.type = 'button';
      addBtn.append(iconEl('add'), document.createTextNode('Add Entry'));
      addBtn.addEventListener('click', () => onAddActivityEntry());
    }
    const box = makeChartCard(
      frag,
      meta.title || '7-Day Timeline (Gantt)',
      'ti-span-12',
      res.charts.gantt.rows.length > 1 ? 'ti-chart-box--tall' : 'ti-chart-box--compact',
      meta.badge || undefined,
      meta.subtitle || undefined,
      'gantt',
      addBtn,
    );
    if (res.charts.gantt.segments.length === 0) {
      const note = res.hasDailyOnlyDays
        ? 'No start/end timestamps exist for this day — Super Productivity only stores daily totals retroactively. Timeline blocks appear automatically as you start, pause, or switch tasks with TimeQuantum installed.'
        : 'No sessions recorded yet. Start a task timer (or pause & resume if one was already running when you installed the plugin) to see blocks here.';
      box.replaceChildren(el('p', 'text-muted text-sm', note));
      box.style.height = 'auto';
      box.style.minHeight = '64px';
    } else {
      queueMount(() =>
        mountedChartMap.set(
          'gantt',
          chartAdapter.mountGantt(box, res.charts.gantt, theme, onGanttSegmentClick, onGanttEmptySlotClick),
        ),
      );
    }
  }

  if (toggles.showChartDailyBars) {
    const meta = getDailyBarsMeta(snapshot, res);
    const barsBox = makeChartCard(frag, meta.title || 'Daily Focus', 'ti-span-12', 'ti-chart-box', undefined, meta.subtitle, 'dailyBars');
    const h2 = barsBox.parentElement?.querySelector('h2');
    if (h2) h2.id = 'tiDailyBarsTitle';
    queueMount(() => mountedChartMap.set('dailyBars', chartAdapter.mountDailyBars(barsBox, res.charts.dailyBars, theme)));
  }

  if (toggles.showChartHistograms) {
    const sessMeta = getSessionHistogramMeta(res);
    const breakMeta = getBreakHistogramMeta(res);
    const sessBox = makeChartCard(frag, 'Session Length Distribution', 'ti-span-6', 'ti-chart-box--compact', undefined, sessMeta.subtitle, 'sessionHistogram');
    const breakBox = makeChartCard(frag, 'Break Length Distribution', 'ti-span-6', 'ti-chart-box--compact', undefined, breakMeta.subtitle, 'breakHistogram');
    queueMount(() => mountedChartMap.set('sessionHistogram', chartAdapter.mountHistogram(sessBox, res.charts.sessionHistogram, theme)));
    queueMount(() => mountedChartMap.set('breakHistogram', chartAdapter.mountHistogram(breakBox, res.charts.breakHistogram, theme)));
  }

  if (toggles.showChartHourHeatmap) {
    const meta = getHourHeatmapMeta(res);
    const heatBox = makeChartCard(frag, 'Hour-of-Day Productivity Heatmap', 'ti-span-12', 'ti-chart-box', undefined, meta.subtitle, 'hourHeatmap');
    queueMount(() => mountedChartMap.set('hourHeatmap', chartAdapter.mountHourHeatmap(heatBox, res.charts.hourHeatmap, theme)));
  }

  if (toggles.showChartMonthCalendar && snapshot.prefs.activeTab === 'month') {
    const meta = getMonthCalendarMeta(res);
    const calBox = makeChartCard(frag, meta.title || 'Monthly Calendar', 'ti-span-12', 'ti-chart-box', undefined, meta.subtitle, 'monthCalendar');
    queueMount(() => mountedChartMap.set('monthCalendar', chartAdapter.mountMonthCalendar(calBox, res.charts.monthCalendar, theme)));
  }

  if (toggles.showChartYearOverview && snapshot.prefs.activeTab === 'year') {
    const barsMeta = getYearMonthlyBarsMeta(res);
    const calMeta = getYearCalendarMeta(res);
    const yearBarsBox = makeChartCard(frag, barsMeta.title || 'Monthly Totals', 'ti-span-12', 'ti-chart-box', undefined, barsMeta.subtitle, 'yearMonthlyBars');
    const yearCalBox = makeChartCard(frag, calMeta.title || 'Full-Year Calendar', 'ti-span-12', 'ti-chart-box--compact', undefined, calMeta.subtitle, 'yearCalendar');
    queueMount(() => mountedChartMap.set('yearMonthlyBars', chartAdapter.mountYearMonthlyBars(yearBarsBox, res.charts.yearOverview, theme)));
    queueMount(() => mountedChartMap.set('yearCalendar', chartAdapter.mountYearCalendar(yearCalBox, res.charts.yearOverview, theme)));
  }

  if (toggles.showChartFocusRatio) {
    const fr = res.charts.focusRatio;
    const meta = getFocusRatioMeta(res);
    const card = el('div', 'card ti-span-6');
    const head = el('div', 'ti-card-head');
    const titleGroup = el('div', 'ti-card-title-group');
    const frSub = el('div', 'ti-card-sub', meta.subtitle || '');
    frSub.dataset.cardSub = 'focusRatio';
    titleGroup.append(el('h2', '', 'Focus Ratio'), frSub);
    head.append(titleGroup);
    card.append(head);

    const layout = el('div', 'ti-focus-ratio-layout');
    const donutBox = el('div', 'ti-focus-ratio-donut');
    queueMount(() => mountedChartMap.set('focusRatio', chartAdapter.mountFocusRatio(donutBox, fr, theme)));

    const list = el('ul', 'ti-breakdown-list');
    list.id = 'tiFocusRatioList';
    fillFocusRatioList(list, fr, theme);
    layout.append(donutBox, list);
    card.append(layout);
    frag.append(card);
  }

  if (toggles.showChartTopTasks) {
    renderBreakdownCard(frag, snapshot, res, theme, chartAdapter, mountedChartMap, onChangeGroupBy, pendingMounts);
  }

  if (toggles.showChartWeeklyTrend) {
    const meta = getWeeklyTrendMeta(res);
    const wtBox = makeChartCard(frag, 'Last 12 Weeks', 'ti-span-12', 'ti-chart-box--compact', meta.badge, undefined, 'weeklyTrend');
    queueMount(() => mountedChartMap.set('weeklyTrend', chartAdapter.mountWeeklyTrend(wtBox, res.charts.weeklyTrend, theme)));
  }

  if (toggles.showChartFocusTrend) {
    const meta = getFocusTrendMeta(res);
    const ftBox = makeChartCard(frag, 'Focus vs. Fragmentation Trend', 'ti-span-12', 'ti-chart-box', undefined, meta.subtitle, 'focusTrend');
    queueMount(() => mountedChartMap.set('focusTrend', chartAdapter.mountFocusTrend(ftBox, res.charts.focusTrend, theme)));
  }

  if (toggles.showChartFatigueCurve) {
    const meta = getFatigueCurveMeta(res);
    const fcBox = makeChartCard(frag, 'Break Timing & Fatigue Curve', 'ti-span-6', 'ti-chart-box', meta.badge || undefined, meta.subtitle, 'fatigueCurve');
    queueMount(() => mountedChartMap.set('fatigueCurve', chartAdapter.mountFatigueCurve(fcBox, res.charts.fatigueCurve, theme)));
  }

  if (toggles.showChartWorkdayDrift) {
    const meta = getWorkdayDriftMeta(snapshot, res);
    const box = makeChartCard(frag, 'Workday Start / End Drift', 'ti-span-6', 'ti-chart-box', undefined, meta.subtitle, 'workdayDrift');
    if (res.charts.workdayDrift.labels.length === 0) {
      box.replaceChildren(el('p', 'text-muted text-sm', 'No workday start/end timestamps available in this period yet.'));
      box.style.height = 'auto';
    } else {
      queueMount(() => mountedChartMap.set('workdayDrift', chartAdapter.mountWorkdayDrift(box, res.charts.workdayDrift, theme)));
    }
  }

  if (toggles.showChartHabits) {
    renderHabitsCard(frag, snapshot, res, theme, chartAdapter, mountedChartMap, habitActions, false, pendingMounts);
  }

  if (toggles.showChartEstimateAccuracy) {
    const meta = getEstimateAccuracyMeta(res);
    const card = el('div', 'card ti-span-12');
    const head = el('div', 'ti-card-head');
    const titleGroup = el('div', 'ti-card-title-group');
    const estSub = el('div', 'ti-card-sub', meta.subtitle || '');
    estSub.dataset.cardSub = 'estimateAccuracy';
    const estBadge = el('span', 'chip text-sm', meta.badge || '');
    estBadge.dataset.cardBadge = 'estimateAccuracy';
    titleGroup.append(el('h2', '', 'Estimate vs. Actual Accuracy'), estSub);
    head.append(titleGroup, estBadge);
    card.append(head);
    if (res.charts.estimateAccuracy.items.length > 0) {
      const box = el('div', 'ti-chart-box');
      card.append(box);
      queueMount(() => mountedChartMap.set('estimateAccuracy', chartAdapter.mountEstimateAccuracy(box, res.charts.estimateAccuracy, theme)));
    } else {
      card.append(el('p', 'text-muted text-sm', 'Add time estimates to tasks in this period to compare estimated vs. actual time.'));
    }
    frag.append(card);
  }

  if (toggles.showChartVelocity) {
    const meta = getVelocityMeta(res);
    const box = makeChartCard(frag, 'Task Completion & Velocity', 'ti-span-6', 'ti-chart-box--compact', undefined, meta.subtitle, 'velocity');
    queueMount(() => mountedChartMap.set('velocity', chartAdapter.mountVelocity(box, res.charts.velocity, theme)));
  }

  if (toggles.showChartGoalHistory) {
    const meta = getGoalHistoryMeta(res);
    const box = makeChartCard(frag, 'Daily Goal History', 'ti-span-6', 'ti-chart-box--compact', undefined, meta.subtitle, 'goalHistory');
    queueMount(() => mountedChartMap.set('goalHistory', chartAdapter.mountGoalHistory(box, res.charts.goalHistory, theme)));
  }

  if (toggles.showChartReschedule) {
    const meta = getRescheduleMeta(res);
    const box = makeChartCard(frag, 'Reschedules & Recurring Tasks', 'ti-span-6', 'ti-chart-box--compact', undefined, meta.subtitle, 'reschedule');
    queueMount(() => mountedChartMap.set('reschedule', chartAdapter.mountReschedule(box, res.charts.reschedule, theme)));
  }

  if (toggles.showChartPlanAdherence) {
    const meta = getPlanAdherenceMeta(res);
    const box = makeChartCard(frag, 'Plan Adherence', 'ti-span-6', 'ti-chart-box--compact', undefined, meta.subtitle, 'planAdherence');
    queueMount(() => mountedChartMap.set('planAdherence', chartAdapter.mountPlanAdherence(box, res.charts.planAdherence, theme)));
  }

  if (toggles.showChartTagTrend) {
    const tt = res.charts.tagTrend;
    const box = makeChartCard(frag, 'Historical Tag Breakdown', 'ti-span-6', 'ti-chart-box--compact', undefined, 'Uses frozen tag snapshots');
    if (tt.series.length === 0) {
      box.replaceChildren(el('p', 'text-muted text-sm', 'No tagged sessions in this period yet.'));
      box.style.height = 'auto';
    } else {
      queueMount(() => mountedChartMap.set('tagTrend', chartAdapter.mountTagTrend(box, tt, theme)));
    }
  }

  if (toggles.showChartDeviceBreakdown) {
    const db = res.charts.deviceBreakdown;
    const box = makeChartCard(frag, 'Per-Device Breakdown', 'ti-span-6', 'ti-chart-box--compact', undefined, 'Set friendly labels in Customize Dashboard');
    if (db.items.length === 0) {
      box.replaceChildren(el('p', 'text-muted text-sm', 'No device-tracked work in this period yet.'));
      box.style.height = 'auto';
    } else {
      queueMount(() => mountedChartMap.set('deviceBreakdown', chartAdapter.mountDeviceBreakdown(box, db, theme)));
    }
  }

  // Commit cards to live DOM before mounting ECharts so sizing and fold checks are accurate.
  host.replaceChildren(frag);
  for (const mount of pendingMounts) mount();
}
