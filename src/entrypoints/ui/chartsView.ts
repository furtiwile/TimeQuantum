import { DEFAULT_PREFS, HostSnapshot, VisualToggles } from '../../domain/types';
import type { AnalyticsResult, ChartAdapter, ChartHandle, GanttSegment } from '../../domain/interfaces';
import { readThemeFromCss } from '../../infrastructure/echartsAdapter';
import { formatDisplayMonth } from '../../domain/time';
import { $, el } from './dom';
import { HabitsViewActions, renderHabitsCard } from './habitsView';

export function disposeCharts(mountedChartMap: Map<string, ChartHandle<any>>): void {
  for (const handle of mountedChartMap.values()) handle.dispose();
  mountedChartMap.clear();
}

export function structuralSignatureFromResult(
  snapshot: HostSnapshot,
  anchorDay: string,
  res: AnalyticsResult,
): string {
  const prefs = snapshot.prefs || DEFAULT_PREFS;
  const theme = readThemeFromCss();
  return JSON.stringify({
    tab: prefs.activeTab,
    anchorDay,
    groupBy: prefs.groupBy,
    p: prefs.selectedProjectId,
    t: prefs.selectedTagId,
    toggles: prefs.toggles,
    hasGantt: res.charts.gantt.segments.length > 0,
    ganttRows: res.charts.gantt.rows.length,
    ganttLive: res.charts.gantt.isLive,
    hasTopTasks: res.charts.topTasks.items.length > 0,
    hasHabits: res.charts.habits.items.length > 0,
    disabledHabitCount: res.charts.habits.items.filter((h) => !h.isEnabled).length,
    deletedHabitCount: snapshot.store.deletedHabitIds.length,
    hasDrift: res.charts.workdayDrift.labels.length > 0,
    hasEst: res.charts.estimateAccuracy.items.length > 0,
    hasDeepBadge: res.charts.fatigueCurve.avgBreakAfterDeepMin !== null,
    hasShallowBadge: res.charts.fatigueCurve.avgBreakAfterShallowMin !== null,
    dailyOnly: res.dailyOnlyDayCount,
    themeKey: `${theme.isDark}|${theme.bg}|${theme.cardBg}|${theme.text}|${theme.primary}`,
  });
}

export function updateMountedChartsInPlace(
  mountedChartMap: Map<string, ChartHandle<any>>,
  res: AnalyticsResult,
): void {
  const theme = readThemeFromCss();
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
    focusTrend: res.charts.focusTrend,
    fatigueCurve: res.charts.fatigueCurve,
    workdayDrift: res.charts.workdayDrift,
    estimateAccuracy: res.charts.estimateAccuracy,
    habits: res.charts.habits,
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
  onGanttSegmentClick: (seg: GanttSegment) => void,
): void {
  disposeCharts(mountedChartMap);
  const host = $('tiCharts');
  host.replaceChildren();
  if (snapshot.prefs.activeTab === 'activity') {
    host.classList.add('hidden');
    return;
  }
  host.classList.remove('hidden');
  const theme = readThemeFromCss();

  if (snapshot.prefs.activeTab === 'habits') {
    renderHabitsCard(host, snapshot, res, theme, chartAdapter, mountedChartMap, habitActions, true);
    return;
  }

  const makeChartCard = (title: string, spanCls: string, boxCls: string, badge?: string): HTMLElement => {
    const card = el('div', `card ${spanCls}`);
    const head = el('div', 'ti-card-head');
    head.append(el('h2', '', title));
    if (badge) head.append(el('span', 'chip text-sm', badge));
    const box = el('div', `ti-chart-box ${boxCls}`);
    card.append(head, box);
    host.append(card);
    return box;
  };

  if (toggles.showChartGantt) {
    const title = snapshot.prefs.activeTab === 'today' ? 'Daily Timeline (Gantt)' : '7-Day Timeline (Gantt)';
    const badge = res.charts.gantt.isLive
      ? 'Live'
      : res.charts.gantt.segments.length === 0
        ? res.hasDailyOnlyDays
          ? 'Daily total only'
          : 'No sessions yet'
        : undefined;
    const box = makeChartCard(
      title,
      'ti-span-12',
      res.charts.gantt.rows.length > 1 ? 'ti-chart-box--tall' : 'ti-chart-box--compact',
      badge,
    );
    if (res.charts.gantt.segments.length === 0) {
      const note = res.hasDailyOnlyDays
        ? 'No start/end timestamps exist for this day — Super Productivity only stores daily totals retroactively. Timeline blocks appear automatically as you start, pause, or switch tasks with TimeQuantum installed.'
        : 'No sessions recorded yet. Start a task timer (or pause & resume if one was already running when you installed the plugin) to see blocks here.';
      box.replaceChildren(el('p', 'text-muted text-sm', note));
      box.style.height = 'auto';
      box.style.minHeight = '64px';
    } else {
      mountedChartMap.set('gantt', chartAdapter.mountGantt(box, res.charts.gantt, theme, onGanttSegmentClick));
    }
  }

  if (toggles.showChartDailyBars) {
    const modeLabel = snapshot.prefs.groupBy === 'tag' ? 'by Tag' : snapshot.prefs.groupBy === 'task' ? 'by Task' : 'by Project';
    mountedChartMap.set(
      'dailyBars',
      chartAdapter.mountDailyBars(makeChartCard(`Daily Focus (${modeLabel})`, 'ti-span-12', 'ti-chart-box'), res.charts.dailyBars, theme),
    );
  }

  if (toggles.showChartHistograms) {
    mountedChartMap.set(
      'sessionHistogram',
      chartAdapter.mountHistogram(makeChartCard('Session Length Distribution', 'ti-span-6', 'ti-chart-box--compact'), res.charts.sessionHistogram, theme),
    );
    mountedChartMap.set(
      'breakHistogram',
      chartAdapter.mountHistogram(makeChartCard('Break Length Distribution', 'ti-span-6', 'ti-chart-box--compact'), res.charts.breakHistogram, theme),
    );
  }

  if (toggles.showChartHourHeatmap) {
    mountedChartMap.set(
      'hourHeatmap',
      chartAdapter.mountHourHeatmap(makeChartCard('Hour-of-Day Productivity Heatmap', 'ti-span-12', 'ti-chart-box'), res.charts.hourHeatmap, theme),
    );
  }

  if (toggles.showChartMonthCalendar && snapshot.prefs.activeTab === 'month') {
    mountedChartMap.set(
      'monthCalendar',
      chartAdapter.mountMonthCalendar(
        makeChartCard(`Monthly Calendar (${formatDisplayMonth(res.charts.monthCalendar.month)})`, 'ti-span-12', 'ti-chart-box'),
        res.charts.monthCalendar,
        theme,
      ),
    );
  }

  if (toggles.showChartYearOverview && snapshot.prefs.activeTab === 'year') {
    mountedChartMap.set(
      'yearMonthlyBars',
      chartAdapter.mountYearMonthlyBars(
        makeChartCard(`Monthly Totals (${res.charts.yearOverview.year})`, 'ti-span-12', 'ti-chart-box'),
        res.charts.yearOverview,
        theme,
      ),
    );
    mountedChartMap.set(
      'yearCalendar',
      chartAdapter.mountYearCalendar(
        makeChartCard(`Full-Year Calendar (${res.charts.yearOverview.year})`, 'ti-span-12', 'ti-chart-box--compact'),
        res.charts.yearOverview,
        theme,
      ),
    );
  }

  if (toggles.showChartFocusRatio) {
    mountedChartMap.set(
      'focusRatio',
      chartAdapter.mountFocusRatio(makeChartCard('Focus Ratio (Time Split)', 'ti-span-6', 'ti-chart-box'), res.charts.focusRatio, theme),
    );
  }

  if (toggles.showChartTopTasks) {
    const box = makeChartCard('Top Time Sinks', 'ti-span-6', 'ti-chart-box');
    if (res.charts.topTasks.items.length === 0) {
      box.replaceChildren(el('p', 'text-muted text-sm', 'No tracked time in this period yet.'));
      box.style.height = 'auto';
    } else {
      mountedChartMap.set('topTasks', chartAdapter.mountTopTasks(box, res.charts.topTasks, theme));
    }
  }

  if (toggles.showChartFocusTrend) {
    mountedChartMap.set(
      'focusTrend',
      chartAdapter.mountFocusTrend(makeChartCard('Focus vs. Fragmentation Trend', 'ti-span-12', 'ti-chart-box'), res.charts.focusTrend, theme),
    );
  }

  if (toggles.showChartFatigueCurve) {
    const fc = res.charts.fatigueCurve;
    const badgeParts: string[] = [];
    if (fc.avgBreakAfterDeepMin !== null) badgeParts.push(`After deep: ${fc.avgBreakAfterDeepMin}m break`);
    if (fc.avgBreakAfterShallowMin !== null) badgeParts.push(`After shallow: ${fc.avgBreakAfterShallowMin}m`);
    mountedChartMap.set(
      'fatigueCurve',
      chartAdapter.mountFatigueCurve(
        makeChartCard('Break Timing & Fatigue Curve', 'ti-span-6', 'ti-chart-box', badgeParts.join(' · ') || undefined),
        fc,
        theme,
      ),
    );
  }

  if (toggles.showChartWorkdayDrift) {
    const box = makeChartCard('Workday Start / End Drift', 'ti-span-6', 'ti-chart-box');
    if (res.charts.workdayDrift.labels.length === 0) {
      box.replaceChildren(el('p', 'text-muted text-sm', 'No workday start/end timestamps available in this period yet.'));
      box.style.height = 'auto';
    } else {
      mountedChartMap.set('workdayDrift', chartAdapter.mountWorkdayDrift(box, res.charts.workdayDrift, theme));
    }
  }

  if (toggles.showChartHabits) {
    renderHabitsCard(host, snapshot, res, theme, chartAdapter, mountedChartMap, habitActions, false);
  }

  if (toggles.showChartEstimateAccuracy) {
    const badge =
      res.charts.estimateAccuracy.items.length > 0
        ? `Avg ${res.charts.estimateAccuracy.overallVariancePct > 0 ? '+' : ''}${res.charts.estimateAccuracy.overallVariancePct}%`
        : 'No estimates';
    const card = el('div', 'card ti-span-12');
    const head = el('div', 'ti-card-head');
    head.append(el('h2', '', 'Estimate vs. Actual Accuracy'), el('span', 'chip text-sm', badge));
    card.append(head);
    if (res.charts.estimateAccuracy.items.length > 0) {
      const box = el('div', 'ti-chart-box');
      card.append(box);
      mountedChartMap.set('estimateAccuracy', chartAdapter.mountEstimateAccuracy(box, res.charts.estimateAccuracy, theme));
    } else {
      card.append(el('p', 'text-muted text-sm', 'Add time estimates to tasks in this period to compare estimated vs. actual time.'));
    }
    host.append(card);
  }
}
