import type { AnalyticsResult } from '../../../../domain/interfaces';
import { DEFAULT_PREFS, GroupByMode, HostSnapshot, VisualToggles } from '../../../../domain/types';
import {
  formatClockFromMinutes,
  formatDisplayDate,
  formatDisplayMonth,
  formatDurationMinutes,
  formatDurationSeconds,
} from '../../../../domain/time';
import { setLatestBreakdownState } from './breakdownCard';

export interface CardMeta {
  title?: string;
  subtitle?: string;
  badge?: string;
}

export function groupByLabel(mode: GroupByMode): string {
  if (mode === 'tag') return 'by Tag';
  if (mode === 'task') return 'by Task';
  if (mode === 'work_status') return 'by Work Status';
  return 'by Project';
}

function applyCardMetaToElements(
  titleEl: HTMLElement | null | undefined,
  subEl: HTMLElement | null | undefined,
  badgeEl: HTMLElement | null | undefined,
  meta: CardMeta,
): void {
  if (meta.title !== undefined && titleEl) titleEl.textContent = meta.title;
  if (meta.subtitle !== undefined && subEl) {
    subEl.textContent = meta.subtitle;
    subEl.classList.toggle('hidden', !meta.subtitle);
  }
  if (meta.badge !== undefined && badgeEl) {
    badgeEl.textContent = meta.badge;
    badgeEl.classList.toggle('hidden', !meta.badge);
  }
}

export function setCardMeta(key: string, title?: string, subtitle?: string, badge?: string): void {
  const titleEl = title !== undefined ? document.querySelector<HTMLElement>(`[data-card-title="${key}"]`) : null;
  const subEl = subtitle !== undefined ? document.querySelector<HTMLElement>(`[data-card-sub="${key}"]`) : null;
  const badgeEl = badge !== undefined ? document.querySelector<HTMLElement>(`[data-card-badge="${key}"]`) : null;
  applyCardMetaToElements(titleEl, subEl, badgeEl, { title, subtitle, badge });
}

export function getGanttMeta(snapshot: HostSnapshot, res: AnalyticsResult): CardMeta {
  const gantt = res.charts.gantt;
  const tab = snapshot.prefs.activeTab;
  const isClamped = (tab === 'month' || tab === 'year') && gantt.rows.length > 0;
  const rangePart = isClamped
    ? `${formatDisplayDate(gantt.rows[0])}–${formatDisplayDate(gantt.rows[gantt.rows.length - 1])}`
    : '';
  const subParts: string[] = [];
  if (rangePart) subParts.push(rangePart);
  if (gantt.segments.length > 0) {
    subParts.push(`${gantt.segments.length} blocks · ${formatClockFromMinutes(gantt.minMinute)}–${formatClockFromMinutes(gantt.maxMinute)}`);
    subParts.push('Click block to edit · click empty slot to add');
  }
  return {
    title: tab === 'today' ? 'Daily Timeline (Gantt)' : '7-Day Timeline (Gantt)',
    badge: gantt.isLive
      ? 'Live'
      : gantt.segments.length === 0
        ? res.hasDailyOnlyDays
          ? 'Daily total only'
          : 'No sessions yet'
        : '',
    subtitle: subParts.join(' · '),
  };
}

export function getDailyBarsMeta(snapshot: HostSnapshot, res: AnalyticsResult): CardMeta {
  return {
    title: `Daily Focus (${groupByLabel(snapshot.prefs.groupBy)})`,
    subtitle: `Total ${formatDurationSeconds(res.totals.workSec)} · Avg ${formatDurationMinutes(res.totals.avgDailyMin)}/day · Goal ${formatDurationMinutes(res.charts.dailyBars.goalMinutes)}`,
  };
}

export function getSessionHistogramMeta(res: AnalyticsResult): CardMeta {
  return {
    subtitle: res.hasSessionData
      ? `${res.totals.sessionCount} sessions · avg ${formatDurationSeconds(res.totals.avgSessionSec)} · longest ${formatDurationSeconds(res.insights.longestSessionSec)}`
      : 'Needs session logs',
  };
}

export function getBreakHistogramMeta(res: AnalyticsResult): CardMeta {
  return {
    subtitle:
      res.totals.breakCount > 0
        ? `${res.totals.breakCount} breaks · avg ${formatDurationSeconds(res.totals.avgBreakSec)} · total ${formatDurationSeconds(res.totals.breakSec)}`
        : 'No breaks recorded',
  };
}

export function getHourHeatmapMeta(res: AnalyticsResult): CardMeta {
  const peakCell = res.charts.hourHeatmap.cells.reduce<[number, number, number] | null>(
    (best, cell) => (!best || cell[2] > best[2] ? cell : best),
    null,
  );
  return {
    subtitle: peakCell
      ? `Peak ${String(peakCell[0]).padStart(2, '0')}:00 · ${formatDurationMinutes(peakCell[2])} focused`
      : 'No timestamped focus yet',
  };
}

export function getMonthCalendarMeta(res: AnalyticsResult): CardMeta {
  let activeCalDays = 0;
  for (const [, m] of res.charts.monthCalendar.cells) {
    if (m > 0) activeCalDays++;
  }
  return {
    title: `Monthly Calendar (${formatDisplayMonth(res.charts.monthCalendar.month)})`,
    subtitle: `${activeCalDays} tracked day${activeCalDays === 1 ? '' : 's'} · peak ${formatDurationMinutes(res.charts.monthCalendar.maxMinutes)}`,
  };
}

export function getYearMonthlyBarsMeta(res: AnalyticsResult): CardMeta {
  const yearTotalMin = res.charts.yearOverview.monthTotalsMin.reduce((s, m) => s + m, 0);
  return {
    title: `Monthly Totals (${res.charts.yearOverview.year})`,
    subtitle: `Total ${formatDurationMinutes(yearTotalMin)} across 12 months`,
  };
}

export function getYearCalendarMeta(res: AnalyticsResult): CardMeta {
  let yearActiveDays = 0;
  for (const [, m] of res.charts.yearOverview.calendarCells) {
    if (m > 0) yearActiveDays++;
  }
  return {
    title: `Full-Year Calendar (${res.charts.yearOverview.year})`,
    subtitle: `${yearActiveDays} tracked day${yearActiveDays === 1 ? '' : 's'} · peak ${formatDurationMinutes(res.charts.yearOverview.maxDayMin)}`,
  };
}

export function getFocusRatioMeta(res: AnalyticsResult): CardMeta {
  const fr = res.charts.focusRatio;
  const totalMin = fr.deepWorkMin + fr.shallowWorkMin + fr.breakMin + fr.idleMin;
  return {
    subtitle: totalMin > 0 ? `${formatDurationMinutes(totalMin)} total time split` : 'Time distribution across categories',
  };
}

export function getWeeklyTrendMeta(res: AnalyticsResult): CardMeta {
  const wt = res.charts.weeklyTrend;
  return {
    badge: `Avg ${formatDurationMinutes(wt.avgWeeklyMin)}/wk · target ${formatDurationMinutes(wt.weeklyGoalMin)}`,
  };
}

export function getFocusTrendMeta(res: AnalyticsResult): CardMeta {
  return {
    subtitle: res.hasSessionData
      ? `Deep Work ${res.insights.deepWorkPct}% · Avg Session ${formatDurationSeconds(res.totals.avgSessionSec)} · ${res.insights.switchesPerHour}/hr switches`
      : 'Needs session logs',
  };
}

export function getFatigueCurveMeta(res: AnalyticsResult): CardMeta {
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
  return {
    subtitle:
      bestHr >= 0
        ? `Longest avg focus at ${String(bestHr).padStart(2, '0')}:00 (${bestAvg}m)`
        : 'Session duration by hour of day',
    badge: badgeParts.join(' · '),
  };
}

export function getWorkdayDriftMeta(snapshot: HostSnapshot, res: AnalyticsResult): CardMeta {
  const drift = res.charts.workdayDrift;
  const span = res.insights.workdaySpan;
  const isTodayView = snapshot.prefs.activeTab === 'today';
  const subtitle =
    isTodayView && drift.startMin.length > 0
      ? `Start ${formatClockFromMinutes(drift.startMin[0])} · End ${formatClockFromMinutes(drift.endMin[0])}`
      : span.avgStartMin !== null && span.avgEndMin !== null
        ? `Avg ${formatClockFromMinutes(span.avgStartMin)}–${formatClockFromMinutes(span.avgEndMin)}${span.consistencyScore !== null ? ` · Consistency ${span.consistencyScore}/100` : ''}`
        : 'Daily start & end clock times (excludes today)';
  return { subtitle };
}

export function getEstimateAccuracyMeta(res: AnalyticsResult): CardMeta {
  const est = res.charts.estimateAccuracy;
  return {
    subtitle:
      est.items.length > 0
        ? `${est.items.length} estimated item${est.items.length === 1 ? '' : 's'} compared`
        : 'Compare planned estimates against actual tracked time',
    badge:
      est.items.length > 0
        ? `Avg ${est.overallVariancePct > 0 ? '+' : ''}${est.overallVariancePct}%`
        : 'No estimates',
  };
}

export function getVelocityMeta(res: AnalyticsResult): CardMeta {
  const v = res.charts.velocity;
  return {
    subtitle: `${v.totalCompleted} completed${v.avgCycleHours !== null ? ` · avg cycle ${v.avgCycleHours}h` : ''}`,
  };
}

export function getGoalHistoryMeta(res: AnalyticsResult): CardMeta {
  const g = res.charts.goalHistory;
  return {
    subtitle: `${g.hitCount}/${g.days.length} days hit · streak ${g.currentStreak}d (best ${g.bestStreak}d)`,
  };
}

export function getRescheduleMeta(res: AnalyticsResult): CardMeta {
  const r = res.charts.reschedule;
  return {
    subtitle: `${r.totalReschedules} rescheduled · ${r.doneCount} done · ${r.skippedCount} skipped · ${r.missedCount} missed`,
  };
}

export function getPlanAdherenceMeta(res: AnalyticsResult): CardMeta {
  const p = res.charts.planAdherence;
  return {
    subtitle: p.adherencePct !== null ? `${p.adherencePct}% plan adherence` : 'Captures planned tasks at start of each day',
  };
}

/** Updates dynamic titles, subtitles, and badges across mounted chart cards in a single DOM scan. */
export function updateChartCardHeaders(snapshot: HostSnapshot, res: AnalyticsResult): void {
  const root = document.getElementById('tiCharts') ?? document;
  const titles = new Map<string, HTMLElement>();
  const subs = new Map<string, HTMLElement>();
  const badges = new Map<string, HTMLElement>();
  const nodes = root.querySelectorAll<HTMLElement>('[data-card-title], [data-card-sub], [data-card-badge]');
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const tKey = node.dataset.cardTitle;
    if (tKey) titles.set(tKey, node);
    const sKey = node.dataset.cardSub;
    if (sKey) subs.set(sKey, node);
    const bKey = node.dataset.cardBadge;
    if (bKey) badges.set(bKey, node);
  }
  const apply = (key: string, meta: CardMeta) => {
    applyCardMetaToElements(titles.get(key), subs.get(key), badges.get(key), meta);
  };

  apply('gantt', getGanttMeta(snapshot, res));
  apply('dailyBars', getDailyBarsMeta(snapshot, res));
  apply('sessionHistogram', getSessionHistogramMeta(res));
  apply('breakHistogram', getBreakHistogramMeta(res));
  apply('hourHeatmap', getHourHeatmapMeta(res));

  if (snapshot.prefs.activeTab === 'month') {
    apply('monthCalendar', getMonthCalendarMeta(res));
  }
  if (snapshot.prefs.activeTab === 'year') {
    apply('yearMonthlyBars', getYearMonthlyBarsMeta(res));
    apply('yearCalendar', getYearCalendarMeta(res));
  }

  apply('focusRatio', getFocusRatioMeta(res));
  apply('weeklyTrend', getWeeklyTrendMeta(res));
  apply('focusTrend', getFocusTrendMeta(res));
  apply('fatigueCurve', getFatigueCurveMeta(res));
  apply('workdayDrift', getWorkdayDriftMeta(snapshot, res));
  apply('estimateAccuracy', getEstimateAccuracyMeta(res));
  apply('velocity', getVelocityMeta(res));
  apply('goalHistory', getGoalHistoryMeta(res));
  apply('reschedule', getRescheduleMeta(res));
  apply('planAdherence', getPlanAdherenceMeta(res));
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
  setLatestBreakdownState(res, snapshot);
  const layoutMode =
    prefs.activeTab === 'activity' || prefs.activeTab === 'habits' || prefs.activeTab === 'month' || prefs.activeTab === 'year'
      ? prefs.activeTab
      : 'dayweek';
  let disabledHabitCount = 0;
  for (const h of res.charts.habits.items) {
    if (!h.isEnabled) disabledHabitCount++;
  }
  return JSON.stringify({
    layoutMode,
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
    disabledHabitCount,
    deletedHabitCount: snapshot.store.deletedHabitIds.length,
    deletedHabits: snapshot.store.deletedHabitIds,
    hasHabitsTrend: res.charts.habits.trendBuckets.length > 0,
    habitsTrendKind: res.charts.habits.trendKind,
    hasDrift: res.charts.workdayDrift.labels.length > 0,
    hasEst: res.charts.estimateAccuracy.items.length > 0,
    hasDeepBadge: res.charts.fatigueCurve.avgBreakAfterDeepMin !== null,
    hasShallowBadge: res.charts.fatigueCurve.avgBreakAfterShallowMin !== null,
    dailyOnly: res.dailyOnlyDayCount,
    hasTagTrend: res.charts.tagTrend.series.length > 0,
    hasDeviceBreakdown: res.charts.deviceBreakdown.items.length > 0,
  });
}
