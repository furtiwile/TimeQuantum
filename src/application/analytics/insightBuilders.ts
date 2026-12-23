import {
  MergedStoreData,
  PluginConfig,
  SESSION_IDX,
  SESSION_KIND,
  SessionTuple,
  ViewTab,
  VisualToggles,
} from '../../domain/types';
import type {
  CalloutItem,
  DerivedBreak,
  EstimateAccuracyData,
  EstimateAccuracyItem,
  FatigueCurveData,
  FocusRatioData,
  FocusTrendData,
  HabitAnalyticsItem,
  TopTaskItem,
  TopTasksData,
  WeeklyTrendData,
  WeeklyTrendPoint,
  YearOverviewData,
} from '../../domain/interfaces';
import { addDays, formatDayKey, formatDisplayDate, formatDisplayMonth, formatDurationMinutes, formatShortDate, getRangeDays } from '../../domain/time';
import {
  LookupContext,
  average,
  computeSessionMetrics,
  matchesFilters,
  resolveGroupBuckets,
  sumPeriodWorkSec,
} from './shared';

const FRAGMENTED_SESSION_SEC = 15 * 60;
const LONG_STRETCH_SEC = 120 * 60;
const PEAK_WINDOW_MIN_SEC = 30 * 60;

export function buildEstimateAccuracy(rangeDays: string[], ctx: LookupContext): EstimateAccuracyData {
  const accMap = new Map<string, { id: string; label: string; estMs: number; actMs: number }>();

  for (const t of ctx.leafTasks) {
    if (!t.timeEstimate || t.timeEstimate <= 0 || !matchesFilters(t.id, t.projectId || '', ctx)) continue;
    const spentInRangeMs = rangeDays.reduce((sum, d) => sum + (t.timeSpentOnDay?.[d] || 0), 0);
    if (spentInRangeMs <= 0) continue;

    const key = ctx.query.groupBy === 'project' ? (t.projectId || '__none__') : t.id;
    const label =
      ctx.query.groupBy === 'project'
        ? ctx.projectById.get(key)?.title || ctx.store.projectTitles[key] || 'No Project'
        : t.title;
    const cur = accMap.get(key) || { id: key, label, estMs: 0, actMs: 0 };
    cur.estMs += t.timeEstimate;
    cur.actMs += t.timeSpent || spentInRangeMs;
    accMap.set(key, cur);
  }

  const items: EstimateAccuracyItem[] = Array.from(accMap.values())
    .map((x) => {
      const estimatedMin = Math.round(x.estMs / 60000);
      const actualMin = Math.round(x.actMs / 60000);
      const variancePct = estimatedMin > 0 ? Math.round(((actualMin - estimatedMin) / estimatedMin) * 100) : 0;
      return { id: x.id, label: x.label, estimatedMin, actualMin, variancePct };
    })
    .sort((a, b) => b.actualMin - a.actualMin)
    .slice(0, 10);

  const sumEst = items.reduce((a, x) => a + x.estimatedMin, 0);
  const sumAct = items.reduce((a, x) => a + x.actualMin, 0);
  return { items, overallVariancePct: sumEst > 0 ? Math.round(((sumAct - sumEst) / sumEst) * 100) : 0 };
}

export function buildFocusTrend(
  rangeDays: string[],
  sortedWork: SessionTuple[],
  config: PluginConfig,
  diffMs: number,
  isYear: boolean,
): FocusTrendData {
  const bucketKeys = isYear ? Array.from(new Set(rangeDays.map((d) => d.slice(0, 7)))) : rangeDays;
  const labels = bucketKeys.map((k) => (isYear ? formatDisplayMonth(k) : formatShortDate(k)));
  const grouped = new Map<string, SessionTuple[]>();

  for (const s of sortedWork) {
    const dKey = formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs);
    const key = isYear ? dKey.slice(0, 7) : dKey;
    const list = grouped.get(key) || [];
    list.push(s);
    grouped.set(key, list);
  }

  const deepWorkPct: number[] = [];
  const avgSessionMin: number[] = [];
  const switchesPerHr: number[] = [];

  for (const key of bucketKeys) {
    const list = grouped.get(key) || [];
    if (list.length === 0) {
      deepWorkPct.push(0);
      avgSessionMin.push(0);
      switchesPerHr.push(0);
      continue;
    }
    const m = computeSessionMetrics(list, config, diffMs);
    deepWorkPct.push(m.deepWorkPct);
    avgSessionMin.push(Math.round(m.avgSessionSec / 60));
    switchesPerHr.push(m.switchesPerHour);
  }

  return { labels, deepWorkPct, avgSessionMin, switchesPerHr };
}

export function buildTopTasks(
  rangeDays: string[],
  sortedWork: SessionTuple[],
  sessionWorkByDay: Map<string, number>,
  ctx: LookupContext,
): TopTasksData {
  const agg = new Map<string, { id: string; label: string; color: string; totalSec: number; sessionCount: number }>();

  const addEntry = (taskId: string, projectId: string, sec: number, count: number) => {
    for (const b of resolveGroupBuckets(taskId, projectId, ctx)) {
      const cur = agg.get(b.id) || { id: b.id, label: b.label, color: b.color, totalSec: 0, sessionCount: 0 };
      cur.totalSec += sec * b.weight;
      cur.sessionCount += count;
      agg.set(b.id, cur);
    }
  };

  for (const day of rangeDays) {
    if ((sessionWorkByDay.get(day) || 0) > 0) {
      for (const s of sortedWork) {
        if (formatDayKey(s[SESSION_IDX.START_SEC] * 1000, ctx.query.startOfNextDayDiffMs) !== day) continue;
        addEntry(s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], s[SESSION_IDX.DURATION_SEC], 1);
      }
      continue;
    }
    for (const t of ctx.leafTasks) {
      const ms = t.timeSpentOnDay?.[day];
      if (!ms || ms <= 0 || !matchesFilters(t.id, t.projectId || '', ctx)) continue;
      addEntry(t.id, t.projectId || '', Math.round(ms / 1000), 0);
    }
  }

  const totalSec = Array.from(agg.values()).reduce((sum, x) => sum + x.totalSec, 0);
  const items: TopTaskItem[] = Array.from(agg.values())
    .sort((a, b) => b.totalSec - a.totalSec)
    .slice(0, 10)
    .map((x) => ({
      id: x.id,
      label: x.label,
      color: x.color,
      totalMin: Math.round(x.totalSec / 60),
      pctOfTotal: totalSec > 0 ? Math.round((x.totalSec / totalSec) * 100) : 0,
      sessionCount: x.sessionCount,
      avgSessionMin: x.sessionCount > 0 ? Math.round(x.totalSec / 60 / x.sessionCount) : 0,
    }));

  return { items, totalMin: Math.round(totalSec / 60) };
}

export function buildFatigueCurve(
  sortedWork: SessionTuple[],
  breaksInRange: DerivedBreak[],
  deepThresholdSec: number,
): FatigueCurveData {
  const sumSec = new Array(24).fill(0);
  const counts = new Array(24).fill(0);

  for (const s of sortedWork) {
    const h = new Date(s[SESSION_IDX.START_SEC] * 1000).getHours();
    sumSec[h] += s[SESSION_IDX.DURATION_SEC];
    counts[h] += 1;
  }

  const avgSessionMinByHour = sumSec.map((sec, h) =>
    counts[h] > 0 ? Math.round(sec / 60 / counts[h]) : null,
  );

  const breaksAfterDeep: number[] = [];
  const breaksAfterShallow: number[] = [];
  for (const b of breaksInRange) {
    const prevWork = sortedWork.find((s) => Math.abs(s[SESSION_IDX.START_SEC] + s[SESSION_IDX.DURATION_SEC] - b.startSec) <= 5);
    if (!prevWork) continue;
    const min = b.durationSec / 60;
    if (prevWork[SESSION_IDX.DURATION_SEC] >= deepThresholdSec) breaksAfterDeep.push(min);
    else breaksAfterShallow.push(min);
  }

  const avgDeep = average(breaksAfterDeep);
  const avgShallow = average(breaksAfterShallow);
  return {
    hours: Array.from({ length: 24 }, (_, i) => i),
    avgSessionMinByHour,
    sessionCountByHour: counts,
    avgBreakAfterDeepMin: avgDeep !== null ? Math.round(avgDeep) : null,
    avgBreakAfterShallowMin: avgShallow !== null ? Math.round(avgShallow) : null,
  };
}

export function buildFocusRatio(
  sortedWork: SessionTuple[],
  totalBreakSec: number,
  sessionsInRange: SessionTuple[],
  deepThresholdSec: number,
): FocusRatioData {
  let deepSec = 0;
  let shallowSec = 0;
  for (const s of sortedWork) {
    const dur = s[SESSION_IDX.DURATION_SEC];
    if (dur >= deepThresholdSec) deepSec += dur;
    else shallowSec += dur;
  }
  const idleSec = sessionsInRange
    .filter((s) => s[SESSION_IDX.KIND] === SESSION_KIND.IDLE_DISCARDED)
    .reduce((sum, s) => sum + s[SESSION_IDX.DURATION_SEC], 0);

  return {
    deepWorkMin: Math.round(deepSec / 60),
    shallowWorkMin: Math.round(shallowSec / 60),
    breakMin: Math.round(totalBreakSec / 60),
    idleMin: Math.round(idleSec / 60),
  };
}

export function buildYearOverview(
  year: string,
  store: MergedStoreData,
  sessionWorkByDay: Map<string, number>,
  ctx: LookupContext,
): YearOverviewData {
  const yearDays = getRangeDays('year', `${year}-01-01`).current;
  const yearWork = sumPeriodWorkSec(yearDays, sessionWorkByDay, ctx);
  const monthMap = new Map<string, number>();
  const calendarCells: Array<[string, number]> = [];
  let maxDayMin = 60;

  for (const d of yearDays) {
    const mins = Math.round((yearWork.workSecByDay.get(d) || 0) / 60);
    calendarCells.push([d, mins]);
    if (mins > maxDayMin) maxDayMin = mins;
    const m = d.slice(0, 7);
    monthMap.set(m, (monthMap.get(m) || 0) + mins);
  }

  const months: string[] = [];
  const monthTotalsMin: number[] = [];
  for (let m = 1; m <= 12; m++) {
    const key = `${year}-${String(m).padStart(2, '0')}`;
    months.push(key);
    monthTotalsMin.push(Math.max(monthMap.get(key) || 0, Math.round((store.summaries[key]?.workSec || 0) / 60)));
  }

  return { year, months, monthTotalsMin, calendarCells, maxDayMin };
}

/** Computes a 12-week bar trend ending at `anchorDay`, highlighting the active week. */
export function buildWeeklyTrend(
  anchorDay: string,
  filteredSessions: SessionTuple[],
  ctx: LookupContext,
): WeeklyTrendData {
  const diffMs = ctx.query.startOfNextDayDiffMs;
  const weeks: WeeklyTrendPoint[] = [];
  const allWeekDays: string[] = [];
  const weekRanges: Array<{ startDay: string; endDay: string; days: string[]; isSelected: boolean }> = [];

  for (let w = 11; w >= 0; w--) {
    const endDay = addDays(anchorDay, -w * 7);
    const days: string[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = addDays(endDay, -i);
      days.push(d);
      allWeekDays.push(d);
    }
    weekRanges.push({ startDay: days[0], endDay, days, isSelected: w === 0 });
  }

  const allSet = new Set(allWeekDays);
  const sessByDay = new Map<string, number>();
  for (const s of filteredSessions) {
    if (s[SESSION_IDX.KIND] !== SESSION_KIND.WORK) continue;
    const d = formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs);
    if (allSet.has(d)) sessByDay.set(d, (sessByDay.get(d) || 0) + s[SESSION_IDX.DURATION_SEC]);
  }
  const period = sumPeriodWorkSec(allWeekDays, sessByDay, ctx);

  let nonZeroSum = 0;
  let nonZeroCount = 0;
  for (const wr of weekRanges) {
    const totalSec = wr.days.reduce((sum, d) => sum + (period.workSecByDay.get(d) || 0), 0);
    const totalMin = Math.round(totalSec / 60);
    if (totalMin > 0) {
      nonZeroSum += totalMin;
      nonZeroCount += 1;
    }
    weeks.push({
      startDay: wr.startDay,
      endDay: wr.endDay,
      label: formatShortDate(wr.startDay),
      totalMin,
      isSelected: wr.isSelected,
    });
  }

  return {
    weeks,
    avgWeeklyMin: nonZeroCount > 0 ? Math.round(nonZeroSum / nonZeroCount) : 0,
    weeklyGoalMin: ctx.config.dailyGoalMinutes * 5,
  };
}

export function buildCallouts(
  sortedWork: SessionTuple[],
  metrics: ReturnType<typeof computeSessionMetrics>,
  dailyOnlyCount: number,
  config: PluginConfig,
  taskTitles: Record<string, string> = {},
  toggles?: Partial<VisualToggles>,
): CalloutItem[] {
  const show = (k: keyof VisualToggles): boolean => toggles?.[k] ?? true;
  const callouts: CalloutItem[] = [];

  if (show('showCalloutFragmentedFocus') && sortedWork.length >= 4) {
    const shortCount = sortedWork.filter((s) => s[SESSION_IDX.DURATION_SEC] < FRAGMENTED_SESSION_SEC).length;
    const fragPct = Math.round((shortCount / sortedWork.length) * 100);
    if (fragPct >= 50) {
      callouts.push({ level: 'warning', text: `Fragmented focus: ${fragPct}% of logged sessions were under 15 minutes. Try batching small tasks.` });
    } else if (metrics.deepWorkPct >= 60) {
      callouts.push({ level: 'success', text: `Strong deep work: ${metrics.deepWorkPct}% of your tracked time was in sessions of ${config.deepWorkThresholdMinutes}m+.` });
    }
  }

  if (show('showCalloutLongStretch') && metrics.longestSessionSec >= LONG_STRETCH_SEC) {
    callouts.push({ level: 'warning', text: `Long stretch without a break: your longest uninterrupted session hit ${Math.round(metrics.longestSessionSec / 60)} min.` });
  }

  if (show('showCalloutHighSwitching') && metrics.switchesPerHour >= 4 && sortedWork.length >= 4) {
    callouts.push({ level: 'warning', text: `High context switching: ${metrics.switchesPerHour} task switches/hour.` });
  }

  if (show('showCalloutPeakWindow')) {
    const hourAgg = new Array(24).fill(0);
    for (const s of sortedWork) {
      hourAgg[new Date(s[SESSION_IDX.START_SEC] * 1000).getHours()] += s[SESSION_IDX.DURATION_SEC];
    }
    let bestStart = -1;
    let bestSum = 0;
    for (let h = 0; h <= 21; h++) {
      const sum3 = hourAgg[h] + hourAgg[h + 1] + hourAgg[h + 2];
      if (sum3 > bestSum) {
        bestSum = sum3;
        bestStart = h;
      }
    }
    if (bestStart >= 0 && bestSum >= PEAK_WINDOW_MIN_SEC) {
      callouts.push({
        level: 'info',
        text: `Peak focus window: ${String(bestStart).padStart(2, '0')}:00–${String(bestStart + 3).padStart(2, '0')}:00 (${Math.round(bestSum / 60)} min logged).`,
      });
    }
  }

  const deepThresholdSec = config.deepWorkThresholdMinutes * 60;
  const needDeep = show('showCalloutBestDeepWindow');
  const needInterrupted = show('showCalloutInterruptedTask');
  if (needDeep || needInterrupted) {
    const deepHourAgg = new Array(24).fill(0);
    const shortByTask = new Map<string, number>();
    for (const s of sortedWork) {
      if (needDeep && s[SESSION_IDX.DURATION_SEC] >= deepThresholdSec) {
        deepHourAgg[new Date(s[SESSION_IDX.START_SEC] * 1000).getHours()] += s[SESSION_IDX.DURATION_SEC];
      }
      if (needInterrupted && s[SESSION_IDX.DURATION_SEC] < 600 && s[SESSION_IDX.TASK_ID]) {
        shortByTask.set(s[SESSION_IDX.TASK_ID], (shortByTask.get(s[SESSION_IDX.TASK_ID]) || 0) + 1);
      }
    }
    if (needDeep) {
      let bestDeepStart = -1;
      let bestDeepSum = 0;
      for (let h = 0; h <= 21; h++) {
        const sum3 = deepHourAgg[h] + deepHourAgg[h + 1] + deepHourAgg[h + 2];
        if (sum3 > bestDeepSum) {
          bestDeepSum = sum3;
          bestDeepStart = h;
        }
      }
      if (bestDeepStart >= 0 && bestDeepSum >= deepThresholdSec) {
        callouts.push({
          level: 'success',
          text: `Best deep-work window: ${String(bestDeepStart).padStart(2, '0')}:00–${String(bestDeepStart + 3).padStart(2, '0')}:00 (${formatDurationMinutes(bestDeepSum / 60)} in uninterrupted blocks).`,
        });
      }
    }
    if (needInterrupted) {
      let worstTaskId = '';
      let worstShortCount = 0;
      for (const [taskId, count] of shortByTask.entries()) {
        if (count > worstShortCount) {
          worstShortCount = count;
          worstTaskId = taskId;
        }
      }
      if (worstTaskId && worstShortCount >= 3) {
        const label = taskTitles[worstTaskId] || worstTaskId;
        callouts.push({
          level: 'warning',
          text: `Interrupted task: "${label}" had ${worstShortCount} short (<10m) sessions — try blocking dedicated time or splitting it.`,
        });
      }
    }
  }

  if (callouts.length === 0 && dailyOnlyCount > 0 && sortedWork.length === 0) {
    callouts.push({
      level: 'info',
      text: 'Showing retroactive daily totals from Super Productivity. Session-level insights appear as you track tasks with this plugin enabled.',
    });
  }

  return callouts;
}
