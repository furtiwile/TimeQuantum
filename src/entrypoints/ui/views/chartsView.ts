import { DEFAULT_PREFS, GroupByMode, HostSnapshot, VisualToggles } from '../../../domain/types';
import type { AnalyticsResult, ChartAdapter, ChartHandle, GanttSegment } from '../../../domain/interfaces';
import { readThemeFromCss } from '../../../infrastructure/echarts';
import { formatClockFromMinutes, formatDisplayMonth, formatDurationMinutes, formatDurationSeconds } from '../../../domain/time';
import { $, el } from '../core/dom';
import { HabitsViewActions, renderHabitsCard, updateHabitsCardInPlace } from './habitsView';

let breakdownExpanded = false;
let latestBreakdownRes: AnalyticsResult | null = null;
let latestBreakdownSnapshot: HostSnapshot | undefined;

function syncBreakdownMoreButton(moreBtn: HTMLButtonElement | null, total: number): void {
  if (!moreBtn) return;
  if (total > 6) {
    moreBtn.classList.remove('hidden');
    moreBtn.textContent = breakdownExpanded ? 'Show less' : `Show ${total - 6} more`;
  } else {
    moreBtn.classList.add('hidden');
  }
}

function fillBreakdownList(
  listEl: HTMLElement,
  res: AnalyticsResult,
  snapshot?: HostSnapshot,
): void {
  listEl.replaceChildren();
  const allItems = res.charts.topTasks.items;
  const visibleCount = breakdownExpanded ? allItems.length : Math.min(6, allItems.length);
  const showProjectGoals =
    snapshot?.prefs.groupBy === 'project' &&
    (snapshot?.prefs.toggles.showFeatureProjectGoals ?? true);
  const goals = snapshot?.prefs.projectWeeklyGoals || {};
  const period =
    snapshot?.prefs.activeTab === 'activity' || snapshot?.prefs.activeTab === 'habits'
      ? snapshot.prefs.selectedPeriod
      : snapshot?.prefs.activeTab || 'week';
  const factor = period === 'today' ? 0.2 : period === 'month' ? 4.3 : period === 'year' ? 52 : 1;

  for (const item of allItems.slice(0, visibleCount)) {
    const li = el('li', 'ti-breakdown-row');
    const dot = el('span', 'ti-breakdown-dot');
    dot.style.background = item.color;
    const nameWrap = el('span', 'ti-breakdown-name', item.label);
    const weeklyGoalH = showProjectGoals ? goals[item.id] || 0 : 0;
    if (weeklyGoalH > 0) {
      const targetMin = weeklyGoalH * 60 * factor;
      const pct = Math.min(100, Math.round((item.totalMin / Math.max(1, targetMin)) * 100));
      const track = el('div', 'ti-mini-goal-track');
      const fill = el('div', 'ti-mini-goal-fill');
      fill.style.width = `${pct}%`;
      fill.style.background = pct >= 100 ? 'var(--color-success, #22c55e)' : item.color;
      track.append(fill);
      track.title = `Target: ${Math.round((targetMin / 60) * 10) / 10}h (${pct}%)`;
      nameWrap.append(track);
    }
    li.append(
      dot,
      nameWrap,
      el('span', 'ti-breakdown-dur', formatDurationMinutes(item.totalMin)),
      el('span', 'ti-breakdown-pct', `${item.pctOfTotal}%`),
    );
    listEl.append(li);
  }
}

/** Updates only groupBy-sensitive charts & Breakdown DOM in place — zero unmount or page flash. */
export function updateGroupByInPlace(
  mountedChartMap: Map<string, ChartHandle<any>>,
  res: AnalyticsResult,
  groupBy: GroupByMode,
): void {
  latestBreakdownRes = res;
  const theme = readThemeFromCss();
  const modeLabel = groupBy === 'tag' ? 'by Tag' : groupBy === 'task' ? 'by Task' : 'by Project';
  const dailyTitle = document.getElementById('tiDailyBarsTitle');
  if (dailyTitle) dailyTitle.textContent = `Daily Focus (${modeLabel})`;

  document.querySelectorAll<HTMLButtonElement>('[data-group-mode]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.groupMode === groupBy));
  });

  latestBreakdownRes = res;
  const listEl = document.getElementById('tiBreakdownList');
  if (listEl) fillBreakdownList(listEl, res, latestBreakdownSnapshot);

  syncBreakdownMoreButton(
    document.getElementById('tiBreakdownMoreBtn') as HTMLButtonElement | null,
    res.charts.topTasks.items.length,
  );

  mountedChartMap.get('breakdownDonut')?.update(res.charts.topTasks, theme);
  mountedChartMap.get('dailyBars')?.update(res.charts.dailyBars, theme);
  mountedChartMap.get('estimateAccuracy')?.update(res.charts.estimateAccuracy, theme);
  mountedChartMap.get('gantt')?.update(res.charts.gantt, theme);
}

export function disposeCharts(mountedChartMap: Map<string, ChartHandle<any>>): void {
  for (const handle of mountedChartMap.values()) handle.dispose();
  mountedChartMap.clear();
}

function fillFocusRatioList(
  list: HTMLElement,
  fr: AnalyticsResult['charts']['focusRatio'],
  theme: ReturnType<typeof readThemeFromCss>,
): void {
  list.replaceChildren();
  const totalMin = fr.deepWorkMin + fr.shallowWorkMin + fr.breakMin + fr.idleMin;
  const rows: ReadonlyArray<[string, number, string]> = [
    ['Deep Work', fr.deepWorkMin, theme.success],
    ['Shallow Work', fr.shallowWorkMin, theme.primary],
    ['Breaks', fr.breakMin, theme.warning],
    ['Idle', fr.idleMin, '#9ca3af'],
  ];
  for (const [label, mins, color] of rows) {
    const pct = totalMin > 0 ? Math.round((mins / totalMin) * 100) : 0;
    const li = el('li', 'ti-breakdown-row');
    const dot = el('span', 'ti-breakdown-dot');
    dot.style.background = color;
    li.append(
      dot,
      el('span', 'ti-breakdown-name', label),
      el('span', 'ti-breakdown-dur', formatDurationMinutes(mins)),
      el('span', 'ti-breakdown-pct', `${pct}%`),
    );
    list.append(li);
  }
}

function setCardMeta(key: string, title?: string, subtitle?: string, badge?: string): void {
  if (title !== undefined) {
    const titleEl = document.querySelector<HTMLElement>(`[data-card-title="${key}"]`);
    if (titleEl) titleEl.textContent = title;
  }
  if (subtitle !== undefined) {
    const subEl = document.querySelector<HTMLElement>(`[data-card-sub="${key}"]`);
    if (subEl) subEl.textContent = subtitle;
  }
  if (badge !== undefined) {
    const badgeEl = document.querySelector<HTMLElement>(`[data-card-badge="${key}"]`);
    if (badgeEl) {
      badgeEl.textContent = badge;
      badgeEl.classList.toggle('hidden', !badge);
    }
  }
}

function updateChartCardHeaders(snapshot: HostSnapshot, res: AnalyticsResult): void {
  const modeLabel = snapshot.prefs.groupBy === 'tag' ? 'by Tag' : snapshot.prefs.groupBy === 'task' ? 'by Task' : 'by Project';
  const ganttTitle = snapshot.prefs.activeTab === 'today' ? 'Daily Timeline (Gantt)' : '7-Day Timeline (Gantt)';
  const ganttBadge = res.charts.gantt.isLive
    ? 'Live'
    : res.charts.gantt.segments.length === 0
      ? res.hasDailyOnlyDays
        ? 'Daily total only'
        : 'No sessions yet'
      : '';
  const ganttSub =
    res.charts.gantt.segments.length > 0
      ? `${res.charts.gantt.segments.length} blocks · ${formatClockFromMinutes(res.charts.gantt.minMinute)}–${formatClockFromMinutes(res.charts.gantt.maxMinute)}`
      : '';
  setCardMeta('gantt', ganttTitle, ganttSub, ganttBadge);

  setCardMeta(
    'dailyBars',
    `Daily Focus (${modeLabel})`,
    `Total ${formatDurationSeconds(res.totals.workSec)} · Avg ${formatDurationMinutes(res.totals.avgDailyMin)}/day · Goal ${formatDurationMinutes(res.charts.dailyBars.goalMinutes)}`,
  );

  setCardMeta(
    'sessionHistogram',
    undefined,
    res.hasSessionData
      ? `${res.totals.sessionCount} sessions · avg ${formatDurationSeconds(res.totals.avgSessionSec)} · longest ${formatDurationSeconds(res.insights.longestSessionSec)}`
      : 'Needs session logs',
  );
  setCardMeta(
    'breakHistogram',
    undefined,
    res.totals.breakCount > 0
      ? `${res.totals.breakCount} breaks · avg ${formatDurationSeconds(res.totals.avgBreakSec)} · total ${formatDurationSeconds(res.totals.breakSec)}`
      : 'No breaks recorded',
  );

  const peakCell = res.charts.hourHeatmap.cells.reduce<[number, number, number] | null>(
    (best, cell) => (!best || cell[2] > best[2] ? cell : best),
    null,
  );
  setCardMeta(
    'hourHeatmap',
    undefined,
    peakCell
      ? `Peak ${String(peakCell[0]).padStart(2, '0')}:00 · ${formatDurationMinutes(peakCell[2])} focused`
      : 'No timestamped focus yet',
  );

  if (snapshot.prefs.activeTab === 'month') {
    const activeCalDays = res.charts.monthCalendar.cells.filter(([, m]) => m > 0).length;
    setCardMeta(
      'monthCalendar',
      `Monthly Calendar (${formatDisplayMonth(res.charts.monthCalendar.month)})`,
      `${activeCalDays} tracked day${activeCalDays === 1 ? '' : 's'} · peak ${formatDurationMinutes(res.charts.monthCalendar.maxMinutes)}`,
    );
  }
  if (snapshot.prefs.activeTab === 'year') {
    const yearTotalMin = res.charts.yearOverview.monthTotalsMin.reduce((s, m) => s + m, 0);
    const yearActiveDays = res.charts.yearOverview.calendarCells.filter(([, m]) => m > 0).length;
    setCardMeta(
      'yearMonthlyBars',
      `Monthly Totals (${res.charts.yearOverview.year})`,
      `Total ${formatDurationMinutes(yearTotalMin)} across 12 months`,
    );
    setCardMeta(
      'yearCalendar',
      `Full-Year Calendar (${res.charts.yearOverview.year})`,
      `${yearActiveDays} tracked day${yearActiveDays === 1 ? '' : 's'} · peak ${formatDurationMinutes(res.charts.yearOverview.maxDayMin)}`,
    );
  }

  const fr = res.charts.focusRatio;
  const frTotalMin = fr.deepWorkMin + fr.shallowWorkMin + fr.breakMin + fr.idleMin;
  setCardMeta(
    'focusRatio',
    undefined,
    frTotalMin > 0 ? `${formatDurationMinutes(frTotalMin)} total time split` : 'Time distribution across categories',
  );

  const wt = res.charts.weeklyTrend;
  setCardMeta(
    'weeklyTrend',
    undefined,
    undefined,
    `Avg ${formatDurationMinutes(wt.avgWeeklyMin)}/wk · target ${formatDurationMinutes(wt.weeklyGoalMin)}`,
  );

  setCardMeta(
    'focusTrend',
    undefined,
    res.hasSessionData
      ? `Deep Work ${res.insights.deepWorkPct}% · Avg Session ${formatDurationSeconds(res.totals.avgSessionSec)} · ${res.insights.switchesPerHour}/hr switches`
      : 'Needs session logs',
  );

  const fc = res.charts.fatigueCurve;
  const badgeParts: string[] = [];
  if (fc.avgBreakAfterDeepMin !== null) badgeParts.push(`After deep: ${fc.avgBreakAfterDeepMin}m`);
  if (fc.avgBreakAfterShallowMin !== null) badgeParts.push(`After shallow: ${fc.avgBreakAfterShallowMin}m`);
  let bestHr = -1;
  let bestAvg = -1;
  fc.avgSessionMinByHour.forEach((v, h) => {
    if (v !== null && v > bestAvg) {
      bestAvg = v;
      bestHr = h;
    }
  });
  setCardMeta(
    'fatigueCurve',
    undefined,
    bestHr >= 0 ? `Longest avg focus at ${String(bestHr).padStart(2, '0')}:00 (${bestAvg}m)` : 'Session duration by hour of day',
    badgeParts.join(' · '),
  );

  const drift = res.charts.workdayDrift;
  const span = res.insights.workdaySpan;
  const isTodayView = snapshot.prefs.activeTab === 'today';
  const driftSub =
    isTodayView && drift.startMin.length > 0
      ? `Start ${formatClockFromMinutes(drift.startMin[0])} · End ${formatClockFromMinutes(drift.endMin[0])}`
      : span.avgStartMin !== null && span.avgEndMin !== null
        ? `Avg ${formatClockFromMinutes(span.avgStartMin)}–${formatClockFromMinutes(span.avgEndMin)}${span.consistencyScore !== null ? ` · Consistency ${span.consistencyScore}/100` : ''}`
        : 'Daily start & end clock times (excludes today)';
  setCardMeta('workdayDrift', undefined, driftSub);

  const estItems = res.charts.estimateAccuracy.items;
  setCardMeta(
    'estimateAccuracy',
    undefined,
    estItems.length > 0
      ? `${estItems.length} estimated item${estItems.length === 1 ? '' : 's'} compared`
      : 'Compare planned estimates against actual tracked time',
    estItems.length > 0
      ? `Avg ${res.charts.estimateAccuracy.overallVariancePct > 0 ? '+' : ''}${res.charts.estimateAccuracy.overallVariancePct}%`
      : 'No estimates',
  );

  const v = res.charts.velocity;
  setCardMeta('velocity', undefined, `${v.totalCompleted} completed${v.avgCycleHours !== null ? ` · avg cycle ${v.avgCycleHours}h` : ''}`);
  const g = res.charts.goalHistory;
  setCardMeta('goalHistory', undefined, `${g.hitCount}/${g.days.length} days hit · streak ${g.currentStreak}d (best ${g.bestStreak}d)`);
  const r = res.charts.reschedule;
  setCardMeta('reschedule', undefined, `${r.totalReschedules} rescheduled · ${r.doneCount} done · ${r.skippedCount} skipped · ${r.missedCount} missed`);
  const p = res.charts.planAdherence;
  setCardMeta('planAdherence', undefined, p.adherencePct !== null ? `${p.adherencePct}% plan adherence` : 'Captures planned tasks at start of each day');
}

export function structuralSignatureFromResult(
  snapshot: HostSnapshot,
  _anchorDay: string,
  res: AnalyticsResult,
  effectiveToggles?: VisualToggles,
): string {
  const prefs = snapshot.prefs || DEFAULT_PREFS;
  const toggles = effectiveToggles || prefs.toggles;
  const pp = snapshot.powerPrefs;
  latestBreakdownRes = res;
  latestBreakdownSnapshot = snapshot;
  const theme = readThemeFromCss();
  const layoutMode =
    prefs.activeTab === 'activity' || prefs.activeTab === 'habits' || prefs.activeTab === 'month' || prefs.activeTab === 'year'
      ? prefs.activeTab
      : 'dayweek';
  return JSON.stringify({
    layoutMode,
    groupBy: prefs.groupBy,
    p: prefs.selectedProjectId,
    t: prefs.selectedTagId,
    toggles,
    lazy: pp?.lazyMountCharts ?? false,
    noAnim: pp?.disableChartAnimations ?? false,
    capDpr: pp?.capChartDpr ?? false,
    hasGantt: res.charts.gantt.segments.length > 0,
    ganttTall: res.charts.gantt.rows.length > 1,
    hasTopTasks: res.charts.topTasks.items.length > 0,
    hasWeeklyTrend: res.charts.weeklyTrend.weeks.some((w) => w.totalMin > 0),
    hasHabits: res.charts.habits.items.length > 0,
    habitsPeriod: prefs.activeTab === 'habits' || toggles.showChartHabits ? res.charts.habits.period : '',
    disabledHabitCount: res.charts.habits.items.filter((h) => !h.isEnabled).length,
    deletedHabitCount: snapshot.store.deletedHabitIds.length,
    hasDrift: res.charts.workdayDrift.labels.length > 0,
    hasEst: res.charts.estimateAccuracy.items.length > 0,
    hasDeepBadge: res.charts.fatigueCurve.avgBreakAfterDeepMin !== null,
    hasShallowBadge: res.charts.fatigueCurve.avgBreakAfterShallowMin !== null,
    dailyOnly: res.dailyOnlyDayCount,
    hasTagTrend: res.charts.tagTrend.series.length > 0,
    hasDeviceBreakdown: res.charts.deviceBreakdown.items.length > 0,
    themeKey: `${theme.isDark}|${theme.bg}|${theme.cardBg}|${theme.text}|${theme.primary}`,
  });
}

export function updateMountedChartsInPlace(
  mountedChartMap: Map<string, ChartHandle<any>>,
  res: AnalyticsResult,
  snapshot?: HostSnapshot,
  habitActions?: HabitsViewActions,
): void {
  latestBreakdownRes = res;
  if (snapshot) latestBreakdownSnapshot = snapshot;
  const theme = readThemeFromCss();
  if (snapshot) updateChartCardHeaders(snapshot, res);
  const focusList = document.getElementById('tiFocusRatioList');
  if (focusList) fillFocusRatioList(focusList, res.charts.focusRatio, theme);
  const breakdownList = document.getElementById('tiBreakdownList');
  if (breakdownList) fillBreakdownList(breakdownList, res, latestBreakdownSnapshot);
  syncBreakdownMoreButton(
    document.getElementById('tiBreakdownMoreBtn') as HTMLButtonElement | null,
    res.charts.topTasks.items.length,
  );
  if (habitActions) updateHabitsCardInPlace(res, habitActions);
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
  onGanttSegmentClick: (seg: GanttSegment) => void,
  onChangeGroupBy: (mode: GroupByMode) => void,
): void {
  disposeCharts(mountedChartMap);
  const host = $('tiCharts');
  host.replaceChildren();
  if (snapshot.prefs.activeTab === 'activity') {
    host.classList.add('hidden');
    return;
  }
  host.classList.remove('hidden');
  latestBreakdownRes = res;
  const theme = readThemeFromCss();

  if (snapshot.prefs.activeTab === 'habits') {
    renderHabitsCard(host, snapshot, res, theme, chartAdapter, mountedChartMap, habitActions, true);
    return;
  }

  const makeChartCard = (
    title: string,
    spanCls: string,
    boxCls: string,
    badge?: string,
    subtitle?: string,
    metaKey?: string,
  ): HTMLElement => {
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
    if (badge || metaKey) {
      const badgeEl = el('span', 'chip text-sm', badge || '');
      if (metaKey) badgeEl.dataset.cardBadge = metaKey;
      if (!badge) badgeEl.classList.add('hidden');
      head.append(badgeEl);
    }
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
    const ganttSub =
      res.charts.gantt.segments.length > 0
        ? `${res.charts.gantt.segments.length} blocks · ${formatClockFromMinutes(res.charts.gantt.minMinute)}–${formatClockFromMinutes(res.charts.gantt.maxMinute)}`
        : undefined;
    const box = makeChartCard(
      title,
      'ti-span-12',
      res.charts.gantt.rows.length > 1 ? 'ti-chart-box--tall' : 'ti-chart-box--compact',
      badge,
      ganttSub,
      'gantt',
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
    const barsSub = `Total ${formatDurationSeconds(res.totals.workSec)} · Avg ${formatDurationMinutes(res.totals.avgDailyMin)}/day · Goal ${formatDurationMinutes(res.charts.dailyBars.goalMinutes)}`;
    const barsBox = makeChartCard(`Daily Focus (${modeLabel})`, 'ti-span-12', 'ti-chart-box', undefined, barsSub, 'dailyBars');
    const h2 = barsBox.parentElement?.querySelector('h2');
    if (h2) h2.id = 'tiDailyBarsTitle';
    mountedChartMap.set('dailyBars', chartAdapter.mountDailyBars(barsBox, res.charts.dailyBars, theme));
  }

  if (toggles.showChartHistograms) {
    const sessSub = res.hasSessionData
      ? `${res.totals.sessionCount} sessions · avg ${formatDurationSeconds(res.totals.avgSessionSec)} · longest ${formatDurationSeconds(res.insights.longestSessionSec)}`
      : 'Needs session logs';
    const breakSub =
      res.totals.breakCount > 0
        ? `${res.totals.breakCount} breaks · avg ${formatDurationSeconds(res.totals.avgBreakSec)} · total ${formatDurationSeconds(res.totals.breakSec)}`
        : 'No breaks recorded';
    mountedChartMap.set(
      'sessionHistogram',
      chartAdapter.mountHistogram(
        makeChartCard('Session Length Distribution', 'ti-span-6', 'ti-chart-box--compact', undefined, sessSub, 'sessionHistogram'),
        res.charts.sessionHistogram,
        theme,
      ),
    );
    mountedChartMap.set(
      'breakHistogram',
      chartAdapter.mountHistogram(
        makeChartCard('Break Length Distribution', 'ti-span-6', 'ti-chart-box--compact', undefined, breakSub, 'breakHistogram'),
        res.charts.breakHistogram,
        theme,
      ),
    );
  }

  if (toggles.showChartHourHeatmap) {
    const peakCell = res.charts.hourHeatmap.cells.reduce<[number, number, number] | null>(
      (best, cell) => (!best || cell[2] > best[2] ? cell : best),
      null,
    );
    const heatSub = peakCell
      ? `Peak ${String(peakCell[0]).padStart(2, '0')}:00 · ${formatDurationMinutes(peakCell[2])} focused`
      : 'No timestamped focus yet';
    mountedChartMap.set(
      'hourHeatmap',
      chartAdapter.mountHourHeatmap(
        makeChartCard('Hour-of-Day Productivity Heatmap', 'ti-span-12', 'ti-chart-box', undefined, heatSub, 'hourHeatmap'),
        res.charts.hourHeatmap,
        theme,
      ),
    );
  }

  if (toggles.showChartMonthCalendar && snapshot.prefs.activeTab === 'month') {
    const activeCalDays = res.charts.monthCalendar.cells.filter(([, m]) => m > 0).length;
    mountedChartMap.set(
      'monthCalendar',
      chartAdapter.mountMonthCalendar(
        makeChartCard(
          `Monthly Calendar (${formatDisplayMonth(res.charts.monthCalendar.month)})`,
          'ti-span-12',
          'ti-chart-box',
          undefined,
          `${activeCalDays} tracked day${activeCalDays === 1 ? '' : 's'} · peak ${formatDurationMinutes(res.charts.monthCalendar.maxMinutes)}`,
          'monthCalendar',
        ),
        res.charts.monthCalendar,
        theme,
      ),
    );
  }

  if (toggles.showChartYearOverview && snapshot.prefs.activeTab === 'year') {
    const yearTotalMin = res.charts.yearOverview.monthTotalsMin.reduce((s, m) => s + m, 0);
    const yearActiveDays = res.charts.yearOverview.calendarCells.filter(([, m]) => m > 0).length;
    mountedChartMap.set(
      'yearMonthlyBars',
      chartAdapter.mountYearMonthlyBars(
        makeChartCard(
          `Monthly Totals (${res.charts.yearOverview.year})`,
          'ti-span-12',
          'ti-chart-box',
          undefined,
          `Total ${formatDurationMinutes(yearTotalMin)} across 12 months`,
          'yearMonthlyBars',
        ),
        res.charts.yearOverview,
        theme,
      ),
    );
    mountedChartMap.set(
      'yearCalendar',
      chartAdapter.mountYearCalendar(
        makeChartCard(
          `Full-Year Calendar (${res.charts.yearOverview.year})`,
          'ti-span-12',
          'ti-chart-box--compact',
          undefined,
          `${yearActiveDays} tracked day${yearActiveDays === 1 ? '' : 's'} · peak ${formatDurationMinutes(res.charts.yearOverview.maxDayMin)}`,
          'yearCalendar',
        ),
        res.charts.yearOverview,
        theme,
      ),
    );
  }

  if (toggles.showChartFocusRatio) {
    const fr = res.charts.focusRatio;
    const totalMin = fr.deepWorkMin + fr.shallowWorkMin + fr.breakMin + fr.idleMin;
    const card = el('div', 'card ti-span-6');
    const head = el('div', 'ti-card-head');
    const titleGroup = el('div', 'ti-card-title-group');
    const frSub = el('div', 'ti-card-sub', totalMin > 0 ? `${formatDurationMinutes(totalMin)} total time split` : 'Time distribution across categories');
    frSub.dataset.cardSub = 'focusRatio';
    titleGroup.append(el('h2', '', 'Focus Ratio'), frSub);
    head.append(titleGroup);
    card.append(head);

    const layout = el('div', 'ti-focus-ratio-layout');
    const donutBox = el('div', 'ti-focus-ratio-donut');
    mountedChartMap.set('focusRatio', chartAdapter.mountFocusRatio(donutBox, fr, theme));

    const list = el('ul', 'ti-breakdown-list');
    list.id = 'tiFocusRatioList';
    fillFocusRatioList(list, fr, theme);
    layout.append(donutBox, list);
    card.append(layout);
    host.append(card);
  }

  if (toggles.showChartTopTasks) {
    const card = el('div', 'card ti-span-6');
    const head = el('div', 'ti-card-head');
    head.append(el('h2', '', 'Breakdown'));

    const switcher = el('div', 'ti-tabs');
    const modes: ReadonlyArray<[GroupByMode, string]> = [
      ['project', 'Projects'],
      ['tag', 'Tags'],
      ['task', 'Tasks'],
    ];
    for (const [mode, lbl] of modes) {
      const btn = el('button', '', lbl);
      btn.type = 'button';
      btn.dataset.groupMode = mode;
      btn.setAttribute('aria-pressed', String(snapshot.prefs.groupBy === mode));
      btn.addEventListener('click', () => {
        if (snapshot.prefs.groupBy !== mode) {
          breakdownExpanded = false;
          onChangeGroupBy(mode);
        }
      });
      switcher.append(btn);
    }
    head.append(switcher);
    card.append(head);

    if (res.charts.topTasks.items.length === 0) {
      card.append(el('p', 'text-muted text-sm', 'No tracked time in this period yet.'));
    } else {
      const layout = el('div', 'ti-breakdown-layout');
      const donutBox = el('div', 'ti-breakdown-donut');
      mountedChartMap.set('breakdownDonut', chartAdapter.mountBreakdownDonut(donutBox, res.charts.topTasks, theme));

      const rightWrap = el('div', 'stack');
      const list = el('ul', 'ti-breakdown-list');
      list.id = 'tiBreakdownList';
      latestBreakdownRes = res;
      latestBreakdownSnapshot = snapshot;
      fillBreakdownList(list, res, snapshot);
      rightWrap.append(list);

      const moreBtn = el('button', 'ti-pill-btn');
      moreBtn.id = 'tiBreakdownMoreBtn';
      moreBtn.type = 'button';
      moreBtn.style.alignSelf = 'flex-start';
      syncBreakdownMoreButton(moreBtn, res.charts.topTasks.items.length);
      moreBtn.addEventListener('click', () => {
        if (!latestBreakdownRes) return;
        breakdownExpanded = !breakdownExpanded;
        fillBreakdownList(list, latestBreakdownRes, latestBreakdownSnapshot);
        syncBreakdownMoreButton(moreBtn, latestBreakdownRes.charts.topTasks.items.length);
      });
      rightWrap.append(moreBtn);

      layout.append(donutBox, rightWrap);
      card.append(layout);
    }
    host.append(card);
  }

  if (toggles.showChartWeeklyTrend) {
    const wt = res.charts.weeklyTrend;
    const badge = `Avg ${formatDurationMinutes(wt.avgWeeklyMin)}/wk · target ${formatDurationMinutes(wt.weeklyGoalMin)}`;
    mountedChartMap.set(
      'weeklyTrend',
      chartAdapter.mountWeeklyTrend(
        makeChartCard('Last 12 Weeks', 'ti-span-12', 'ti-chart-box--compact', badge, undefined, 'weeklyTrend'),
        wt,
        theme,
      ),
    );
  }

  if (toggles.showChartFocusTrend) {
    const trendSub = res.hasSessionData
      ? `Deep Work ${res.insights.deepWorkPct}% · Avg Session ${formatDurationSeconds(res.totals.avgSessionSec)} · ${res.insights.switchesPerHour}/hr switches`
      : 'Needs session logs';
    mountedChartMap.set(
      'focusTrend',
      chartAdapter.mountFocusTrend(
        makeChartCard('Focus vs. Fragmentation Trend', 'ti-span-12', 'ti-chart-box', undefined, trendSub, 'focusTrend'),
        res.charts.focusTrend,
        theme,
      ),
    );
  }

  if (toggles.showChartFatigueCurve) {
    const fc = res.charts.fatigueCurve;
    const badgeParts: string[] = [];
    if (fc.avgBreakAfterDeepMin !== null) badgeParts.push(`After deep: ${fc.avgBreakAfterDeepMin}m`);
    if (fc.avgBreakAfterShallowMin !== null) badgeParts.push(`After shallow: ${fc.avgBreakAfterShallowMin}m`);
    let bestHr = -1;
    let bestAvg = -1;
    fc.avgSessionMinByHour.forEach((v, h) => {
      if (v !== null && v > bestAvg) {
        bestAvg = v;
        bestHr = h;
      }
    });
    const fatigueSub = bestHr >= 0 ? `Longest avg focus at ${String(bestHr).padStart(2, '0')}:00 (${bestAvg}m)` : 'Session duration by hour of day';
    mountedChartMap.set(
      'fatigueCurve',
      chartAdapter.mountFatigueCurve(
        makeChartCard('Break Timing & Fatigue Curve', 'ti-span-6', 'ti-chart-box', badgeParts.join(' · ') || undefined, fatigueSub, 'fatigueCurve'),
        fc,
        theme,
      ),
    );
  }

  if (toggles.showChartWorkdayDrift) {
    const drift = res.charts.workdayDrift;
    const span = res.insights.workdaySpan;
    const isTodayView = snapshot.prefs.activeTab === 'today';
    const driftSub = isTodayView && drift.startMin.length > 0
      ? `Start ${formatClockFromMinutes(drift.startMin[0])} · End ${formatClockFromMinutes(drift.endMin[0])}`
      : span.avgStartMin !== null && span.avgEndMin !== null
        ? `Avg ${formatClockFromMinutes(span.avgStartMin)}–${formatClockFromMinutes(span.avgEndMin)}${span.consistencyScore !== null ? ` · Consistency ${span.consistencyScore}/100` : ''}`
        : 'Daily start & end clock times (excludes today)';
    const box = makeChartCard('Workday Start / End Drift', 'ti-span-6', 'ti-chart-box', undefined, driftSub, 'workdayDrift');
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
    const estItems = res.charts.estimateAccuracy.items;
    const badge = estItems.length > 0 ? `Avg ${res.charts.estimateAccuracy.overallVariancePct > 0 ? '+' : ''}${res.charts.estimateAccuracy.overallVariancePct}%` : 'No estimates';
    const card = el('div', 'card ti-span-12');
    const head = el('div', 'ti-card-head');
    const titleGroup = el('div', 'ti-card-title-group');
    const estSub = el('div', 'ti-card-sub', estItems.length > 0 ? `${estItems.length} estimated item${estItems.length === 1 ? '' : 's'} compared` : 'Compare planned estimates against actual tracked time');
    estSub.dataset.cardSub = 'estimateAccuracy';
    const estBadge = el('span', 'chip text-sm', badge);
    estBadge.dataset.cardBadge = 'estimateAccuracy';
    titleGroup.append(el('h2', '', 'Estimate vs. Actual Accuracy'), estSub);
    head.append(titleGroup, estBadge);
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

  if (toggles.showChartVelocity) {
    const v = res.charts.velocity;
    const sub = `${v.totalCompleted} completed${v.avgCycleHours !== null ? ` · avg cycle ${v.avgCycleHours}h` : ''}`;
    mountedChartMap.set(
      'velocity',
      chartAdapter.mountVelocity(makeChartCard('Task Completion & Velocity', 'ti-span-6', 'ti-chart-box--compact', undefined, sub, 'velocity'), v, theme),
    );
  }

  if (toggles.showChartGoalHistory) {
    const g = res.charts.goalHistory;
    const sub = `${g.hitCount}/${g.days.length} days hit · streak ${g.currentStreak}d (best ${g.bestStreak}d)`;
    mountedChartMap.set(
      'goalHistory',
      chartAdapter.mountGoalHistory(makeChartCard('Daily Goal History', 'ti-span-6', 'ti-chart-box--compact', undefined, sub, 'goalHistory'), g, theme),
    );
  }

  if (toggles.showChartReschedule) {
    const r = res.charts.reschedule;
    const sub = `${r.totalReschedules} rescheduled · ${r.doneCount} done · ${r.skippedCount} skipped · ${r.missedCount} missed`;
    mountedChartMap.set(
      'reschedule',
      chartAdapter.mountReschedule(makeChartCard('Reschedules & Recurring Tasks', 'ti-span-6', 'ti-chart-box--compact', undefined, sub, 'reschedule'), r, theme),
    );
  }

  if (toggles.showChartPlanAdherence) {
    const p = res.charts.planAdherence;
    const sub = p.adherencePct !== null ? `${p.adherencePct}% plan adherence` : 'Captures planned tasks at start of each day';
    mountedChartMap.set(
      'planAdherence',
      chartAdapter.mountPlanAdherence(makeChartCard('Plan Adherence', 'ti-span-6', 'ti-chart-box--compact', undefined, sub, 'planAdherence'), p, theme),
    );
  }

  if (toggles.showChartTagTrend) {
    const tt = res.charts.tagTrend;
    const box = makeChartCard('Historical Tag Breakdown', 'ti-span-6', 'ti-chart-box--compact', undefined, 'Uses frozen tag snapshots');
    if (tt.series.length === 0) {
      box.replaceChildren(el('p', 'text-muted text-sm', 'No tagged sessions in this period yet.'));
      box.style.height = 'auto';
    } else {
      mountedChartMap.set('tagTrend', chartAdapter.mountTagTrend(box, tt, theme));
    }
  }

  if (toggles.showChartDeviceBreakdown) {
    const db = res.charts.deviceBreakdown;
    const box = makeChartCard('Per-Device Breakdown', 'ti-span-6', 'ti-chart-box--compact', undefined, 'Set friendly labels in Customize Dashboard');
    if (db.items.length === 0) {
      box.replaceChildren(el('p', 'text-muted text-sm', 'No device-tracked work in this period yet.'));
      box.style.height = 'auto';
    } else {
      mountedChartMap.set('deviceBreakdown', chartAdapter.mountDeviceBreakdown(box, db, theme));
    }
  }
}
