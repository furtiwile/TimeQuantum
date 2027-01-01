import {
  MergedStoreData,
  PluginConfig,
  SESSION_IDX,
  SESSION_KIND,
  SessionTuple,
  ViewTab,
} from '../../domain/types';
import type {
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
import { findSortedRangeBounds, rangeTimeBoundsSec } from './indexing';
import { addDays, formatDayKey, formatDisplayMonth, formatShortDate, getLocalHourInfo, getRangeDays } from '../../domain/time';
import {
  LookupContext,
  average,
  computeSessionMetrics,
  matchesFilters,
  resolveGroupBuckets,
  sumPeriodWorkSec,
} from './shared';

export function buildEstimateAccuracy(rangeDays: string[], ctx: LookupContext): EstimateAccuracyData {
  const accMap = new Map<string, { id: string; label: string; estMs: number; actMs: number }>();
  const rangeSet = new Set(rangeDays);

  const tasks = ctx.matchingLeafTasks ?? ctx.leafTasks;
  const needFilter = !ctx.matchingLeafTasks;
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (!t.isDone || !t.timeEstimate || t.timeEstimate <= 0 || !t.timeSpentOnDay) continue;
    if (needFilter && !matchesFilters(t.id, t.projectId || '', ctx)) continue;
    let spentInRangeMs = 0;
    const byDay = t.timeSpentOnDay;
    for (const d in byDay) {
      const ms = byDay[d];
      if (ms > 0 && rangeSet.has(d)) spentInRangeMs += ms;
    }
    if (spentInRangeMs <= 0) continue;

    const actBase = t.timeSpent || spentInRangeMs;
    const buckets = resolveGroupBuckets(t.id, t.projectId || '', ctx);
    for (const b of buckets) {
      const cur = accMap.get(b.id) || { id: b.id, label: b.label, estMs: 0, actMs: 0 };
      cur.estMs += t.timeEstimate * b.weight;
      cur.actMs += actBase * b.weight;
      accMap.set(b.id, cur);
    }
  }

  let sumEstMs = 0;
  let sumActMs = 0;
  for (const x of accMap.values()) {
    sumEstMs += x.estMs;
    sumActMs += x.actMs;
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

  return { items, overallVariancePct: sumEstMs > 0 ? Math.round(((sumActMs - sumEstMs) / sumEstMs) * 100) : 0 };
}

export function buildFocusTrend(
  rangeDays: string[],
  sortedWork: SessionTuple[],
  config: PluginConfig,
  diffMs: number,
  isYear: boolean,
  precomputedDayKeys?: string[],
): FocusTrendData {
  const bucketKeys = isYear ? Array.from(new Set(rangeDays.map((d) => d.slice(0, 7)))) : rangeDays;
  const labels = bucketKeys.map((k) => (isYear ? formatDisplayMonth(k) : formatShortDate(k)));
  const grouped = new Map<string, SessionTuple[]>();
  const groupedDayKeys = isYear ? new Map<string, string[]>() : null;

  for (let i = 0; i < sortedWork.length; i++) {
    const s = sortedWork[i];
    const dKey = precomputedDayKeys ? precomputedDayKeys[i] : formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs);
    const key = isYear ? dKey.slice(0, 7) : dKey;
    let list = grouped.get(key);
    if (!list) {
      list = [];
      grouped.set(key, list);
    }
    list.push(s);
    if (groupedDayKeys) {
      let dkList = groupedDayKeys.get(key);
      if (!dkList) {
        dkList = [];
        groupedDayKeys.set(key, dkList);
      }
      dkList.push(dKey);
    }
  }

  const deepWorkPct: number[] = [];
  const avgSessionMin: number[] = [];
  const switchesPerHr: number[] = [];

  for (const key of bucketKeys) {
    const list = grouped.get(key);
    if (!list || list.length === 0) {
      deepWorkPct.push(0);
      avgSessionMin.push(0);
      switchesPerHr.push(0);
      continue;
    }
    const m = computeSessionMetrics(list, config, diffMs, groupedDayKeys?.get(key), !isYear);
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
  workByDay?: Map<string, SessionTuple[]>,
  dailyOnlyDays?: string[],
): TopTasksData {
  const agg = new Map<
    string,
    { id: string; label: string; color: string; totalSec: number; loggedSessionSec: number; sessionCount: number }
  >();
  const dailyOnlySet = new Set<string>(dailyOnlyDays);

  const addEntry = (taskId: string, projectId: string, sec: number, count: number) => {
    for (const b of resolveGroupBuckets(taskId, projectId, ctx)) {
      const cur = agg.get(b.id) || {
        id: b.id,
        label: b.label,
        color: b.color,
        totalSec: 0,
        loggedSessionSec: 0,
        sessionCount: 0,
      };
      cur.totalSec += sec * b.weight;
      if (count > 0) cur.loggedSessionSec += sec;
      cur.sessionCount += count;
      agg.set(b.id, cur);
    }
  };

  if (workByDay) {
    for (const day of rangeDays) {
      if ((sessionWorkByDay.get(day) || 0) > 0) {
        for (const s of workByDay.get(day) || []) {
          addEntry(s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], s[SESSION_IDX.DURATION_SEC], 1);
        }
      } else if (!dailyOnlyDays) {
        dailyOnlySet.add(day);
      }
    }
  } else {
    const rangeSet = new Set(rangeDays);
    for (const s of sortedWork) {
      const d = formatDayKey(s[SESSION_IDX.START_SEC] * 1000, ctx.query.startOfNextDayDiffMs);
      if (rangeSet.has(d) && (sessionWorkByDay.get(d) || 0) > 0) {
        addEntry(s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], s[SESSION_IDX.DURATION_SEC], 1);
      }
    }
    if (!dailyOnlyDays) {
      for (const day of rangeDays) {
        if ((sessionWorkByDay.get(day) || 0) <= 0) dailyOnlySet.add(day);
      }
    }
  }

  if (dailyOnlySet.size > 0) {
    const tasks = ctx.matchingLeafTasks ?? ctx.leafTasks;
    const needFilter = !ctx.matchingLeafTasks;
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      const byDay = t.timeSpentOnDay;
      if (!byDay) continue;
      if (needFilter && !matchesFilters(t.id, t.projectId || '', ctx)) continue;
      for (const d in byDay) {
        const ms = byDay[d];
        if (!dailyOnlySet.has(d) || !ms || ms <= 0) continue;
        addEntry(t.id, t.projectId || '', Math.round(ms / 1000), 0);
      }
    }
  }

  let totalSec = 0;
  for (const x of agg.values()) totalSec += x.totalSec;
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
      avgSessionMin: x.sessionCount > 0 ? Math.round(x.loggedSessionSec / 60 / x.sessionCount) : 0,
    }));

  return { items, totalMin: Math.round(totalSec / 60) };
}

export function buildFatigueCurve(
  sortedWork: SessionTuple[],
  breaksInRange: DerivedBreak[],
  deepThresholdSec: number,
  diffMs = 0,
): FatigueCurveData {
  const sumSec = new Array(24).fill(0);
  const counts = new Array(24).fill(0);

  for (const s of sortedWork) {
    const h = getLocalHourInfo(s[SESSION_IDX.START_SEC] * 1000, diffMs).hour;
    sumSec[h] += s[SESSION_IDX.DURATION_SEC];
    counts[h] += 1;
  }

  const avgSessionMinByHour = sumSec.map((sec, h) =>
    counts[h] > 0 ? Math.round(sec / 60 / counts[h]) : null,
  );

  let deepBreakSum = 0;
  let deepBreakCount = 0;
  let shallowBreakSum = 0;
  let shallowBreakCount = 0;
  let wIdx = 0;
  for (let i = 0; i < breaksInRange.length; i++) {
    const b = breaksInRange[i];
    while (
      wIdx < sortedWork.length &&
      sortedWork[wIdx][SESSION_IDX.START_SEC] + sortedWork[wIdx][SESSION_IDX.DURATION_SEC] < b.startSec - 5
    ) {
      wIdx += 1;
    }
    let prevWork: SessionTuple | null = null;
    for (let j = wIdx; j < sortedWork.length; j++) {
      const w = sortedWork[j];
      if (w[SESSION_IDX.START_SEC] > b.startSec + 5) break;
      const end = w[SESSION_IDX.START_SEC] + w[SESSION_IDX.DURATION_SEC];
      if (Math.abs(end - b.startSec) <= 5) {
        prevWork = w;
        break;
      }
    }
    if (!prevWork) continue;
    const min = b.durationSec / 60;
    if (prevWork[SESSION_IDX.DURATION_SEC] >= deepThresholdSec) {
      deepBreakSum += min;
      deepBreakCount += 1;
    } else {
      shallowBreakSum += min;
      shallowBreakCount += 1;
    }
  }

  return {
    hours: Array.from({ length: 24 }, (_, i) => i),
    avgSessionMinByHour,
    sessionCountByHour: counts,
    avgBreakAfterDeepMin: deepBreakCount > 0 ? Math.round(deepBreakSum / deepBreakCount) : null,
    avgBreakAfterShallowMin: shallowBreakCount > 0 ? Math.round(shallowBreakSum / shallowBreakCount) : null,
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
  let idleSec = 0;
  for (const s of sessionsInRange) {
    if (s[SESSION_IDX.KIND] === SESSION_KIND.IDLE_DISCARDED) idleSec += s[SESSION_IDX.DURATION_SEC];
  }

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
  precomputedWorkByDay?: Map<string, number>,
  precomputedYearDays?: string[],
): YearOverviewData {
  const yearDays =
    precomputedYearDays &&
    precomputedYearDays.length >= 365 &&
    precomputedYearDays[0] === `${year}-01-01` &&
    precomputedYearDays[precomputedYearDays.length - 1] === `${year}-12-31`
      ? precomputedYearDays
      : getRangeDays('year', `${year}-01-01`).current;
  const workSecByDay = precomputedWorkByDay || sumPeriodWorkSec(yearDays, sessionWorkByDay, ctx).workSecByDay;
  const monthMap = new Map<string, number>();
  const calendarCells: Array<[string, number]> = [];
  let maxDayMin = 60;

  for (const d of yearDays) {
    const mins = Math.round((workSecByDay.get(d) || 0) / 60);
    calendarCells.push([d, mins]);
    if (mins > maxDayMin) maxDayMin = mins;
    const m = d.slice(0, 7);
    monthMap.set(m, (monthMap.get(m) || 0) + mins);
  }

  const workMode = ctx.query.selectedWorkMode || 'all';
  const noFilters =
    workMode === 'all' &&
    ctx.query.selectedProjectId === 'all' &&
    ctx.query.selectedTagId === 'all';
  const onlyProjectFilter =
    workMode === 'all' &&
    ctx.query.selectedProjectId !== 'all' &&
    ctx.query.selectedTagId === 'all';

  const months: string[] = [];
  const monthTotalsMin: number[] = [];
  for (let m = 1; m <= 12; m++) {
    const key = `${year}-${String(m).padStart(2, '0')}`;
    months.push(key);
    const sum = store.summaries[key];
    const summarySec = noFilters
      ? sum?.workSec || 0
      : onlyProjectFilter
        ? sum?.byProject?.[ctx.query.selectedProjectId] || 0
        : 0;
    monthTotalsMin.push(Math.max(monthMap.get(key) || 0, Math.round(summarySec / 60)));
  }

  return { year, months, monthTotalsMin, calendarCells, maxDayMin };
}

/** Computes a 12-week bar trend ending at `anchorDay`, highlighting the active week. */
export function buildWeeklyTrend(
  anchorDay: string,
  sessions: SessionTuple[],
  ctx: LookupContext,
  curWorkByDay?: Map<string, number>,
  prevWorkByDay?: Map<string, number>,
): WeeklyTrendData {
  const diffMs = ctx.query.startOfNextDayDiffMs;
  const weeks: WeeklyTrendPoint[] = [];
  const missingDays: string[] = [];
  const precomputed = new Map<string, number>();
  const weekRanges: Array<{ startDay: string; endDay: string; days: string[]; isSelected: boolean }> = [];

  for (let w = 11; w >= 0; w--) {
    const endDay = addDays(anchorDay, -w * 7);
    const days: string[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = addDays(endDay, -i);
      days.push(d);
      const curVal = curWorkByDay?.get(d);
      if (curVal !== undefined) {
        precomputed.set(d, curVal);
      } else {
        const prevVal = prevWorkByDay?.get(d);
        if (prevVal !== undefined) precomputed.set(d, prevVal);
        else missingDays.push(d);
      }
    }
    weekRanges.push({ startDay: days[0], endDay, days, isSelected: w === 0 });
  }

  let missingWorkByDay: Map<string, number> | null = null;
  if (missingDays.length > 0) {
    const missingSet = new Set(missingDays);
    const [minSec, maxSec] = rangeTimeBoundsSec(missingDays, diffMs);
    const bounds = findSortedRangeBounds(sessions, minSec, maxSec);
    const scanStart = bounds ? bounds[0] : 0;
    const scanEnd = bounds ? bounds[1] : sessions.length;
    const noActiveFilters =
      (!ctx.query.selectedWorkMode || ctx.query.selectedWorkMode === 'all') &&
      ctx.query.selectedProjectId === 'all' &&
      ctx.query.selectedTagId === 'all';
    const sessByDay = new Map<string, number>();
    for (let i = scanStart; i < scanEnd; i++) {
      const s = sessions[i];
      if (s[SESSION_IDX.KIND] !== SESSION_KIND.WORK) continue;
      const startSec = s[SESSION_IDX.START_SEC];
      if (!bounds && (startSec < minSec || startSec > maxSec)) continue;
      if (!noActiveFilters && !matchesFilters(s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], ctx)) continue;
      const d = formatDayKey(startSec * 1000, diffMs);
      if (missingSet.has(d)) sessByDay.set(d, (sessByDay.get(d) || 0) + s[SESSION_IDX.DURATION_SEC]);
    }
    missingWorkByDay = sumPeriodWorkSec(missingDays, sessByDay, ctx).workSecByDay;
  }

  let nonZeroSum = 0;
  let nonZeroCount = 0;
  for (const wr of weekRanges) {
    let totalSec = 0;
    for (let i = 0; i < wr.days.length; i++) {
      const d = wr.days[i];
      totalSec += precomputed.has(d) ? precomputed.get(d)! : (missingWorkByDay?.get(d) || 0);
    }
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
