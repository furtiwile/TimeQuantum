import {
  BREAK_BUCKET_EDGES_SEC,
  MergedStoreData,
  PluginConfig,
  SESSION_IDX,
  SESSION_KIND,
} from '../domain/types';
import type { AnalyticsQuery, AnalyticsResult, SpDataInput } from '../domain/interfaces';
import { bucketIndex } from '../domain/config';
import { formatDayKey, getRangeDays } from '../domain/time';
import {
  BREAK_BUCKET_LABELS,
  LookupContext,
  SESSION_BUCKET_LABELS,
  collectSpDailyMeta,
  computeActiveAverage,
  computeSessionMetrics,
  deriveHybridBreaks,
  getLeafTasks,
  matchesFilters,
  sumPeriodWorkSec,
} from './analytics/shared';
import {
  buildActivityLog,
  buildDailyBars,
  buildGanttData,
  buildHourHeatmap,
  buildWorkdayDrift,
  buildWorkdaySpan,
} from './analytics/timelineBuilders';
import {
  buildCallouts,
  buildEstimateAccuracy,
  buildFatigueCurve,
  buildFocusRatio,
  buildFocusTrend,
  buildMarkdownReport,
  buildTopTasks,
  buildYearOverview,
} from './analytics/insightBuilders';
import { buildHabitAnalytics } from './analytics/habitsAnalytics';

export { BREAK_BUCKET_LABELS, SESSION_BUCKET_LABELS, deriveHybridBreaks, getLeafTasks };

export function computeAnalytics(
  store: MergedStoreData,
  sp: SpDataInput,
  config: PluginConfig,
  query: AnalyticsQuery,
): AnalyticsResult {
  const { allById, leafTasks } = getLeafTasks(sp.tasks, sp.archivedTasks);
  const ctx: LookupContext = {
    store,
    sp,
    config,
    query,
    allById,
    leafTasks,
    projectById: new Map(sp.projects.map((p) => [p.id, p])),
    tagById: new Map(sp.tags.map((t) => [t.id, t])),
  };

  const { current: rangeDays, previous: previousRangeDays } = getRangeDays(query.tab, query.anchorDay);
  const rangeSet = new Set(rangeDays);
  const prevSet = new Set(previousRangeDays);
  const allDaysSet = new Set([...rangeDays, ...previousRangeDays]);
  const diffMs = query.startOfNextDayDiffMs;

  const filteredSessions = store.sessions.filter(
    (s) => s[SESSION_IDX.KIND] === SESSION_KIND.BREAK || matchesFilters(s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], ctx),
  );
  const sessionsInRange = filteredSessions.filter((s) => rangeSet.has(formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs)));
  const sessionsInPrev = filteredSessions.filter((s) => prevSet.has(formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs)));
  const sortedWork = sessionsInRange
    .filter((s) => s[SESSION_IDX.KIND] === SESSION_KIND.WORK)
    .sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);

  const sessionWorkByDay = new Map<string, number>();
  for (const s of filteredSessions) {
    if (s[SESSION_IDX.KIND] !== SESSION_KIND.WORK) continue;
    const d = formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs);
    if (allDaysSet.has(d)) sessionWorkByDay.set(d, (sessionWorkByDay.get(d) || 0) + s[SESSION_IDX.DURATION_SEC]);
  }

  const curPeriod = sumPeriodWorkSec(rangeDays, sessionWorkByDay, ctx);
  const prevPeriod = sumPeriodWorkSec(previousRangeDays, sessionWorkByDay, ctx);
  const spMeta = collectSpDailyMeta(sp, allDaysSet);

  const breaksInRange = deriveHybridBreaks(sessionsInRange, config.maxBreakGapMinutes, diffMs);
  const breaksInPrev = deriveHybridBreaks(sessionsInPrev, config.maxBreakGapMinutes, diffMs);
  const breakBuckets = new Array(BREAK_BUCKET_EDGES_SEC.length + 1).fill(0);
  let totalBreakSec = 0;
  let totalBreakCount = 0;

  for (const b of breaksInRange) {
    totalBreakSec += b.durationSec;
    totalBreakCount += 1;
    breakBuckets[bucketIndex(b.durationSec, BREAK_BUCKET_EDGES_SEC)] += 1;
  }
  for (const d of curPeriod.dailyOnlyDays) {
    const ms = spMeta.breakSecByDay[d] || 0;
    if (ms > 0) {
      totalBreakSec += Math.round(ms / 1000);
      totalBreakCount += Math.max(1, spMeta.breakNrByDay[d] || 0);
    }
  }
  const prevBreakSec =
    breaksInPrev.reduce((sum, b) => sum + b.durationSec, 0) +
    prevPeriod.dailyOnlyDays.reduce((sum, d) => sum + Math.round((spMeta.breakSecByDay[d] || 0) / 1000), 0);

  const metrics = computeSessionMetrics(sortedWork, config, diffMs);
  const monthKey = query.anchorDay.slice(0, 7);
  if (query.tab === 'month' && sortedWork.length === 0 && store.summaries[monthKey]) {
    const sum = store.summaries[monthKey];
    for (let i = 0; i < metrics.buckets.length; i++) metrics.buckets[i] += sum.sessionBuckets?.[i] || 0;
    for (let i = 0; i < breakBuckets.length; i++) breakBuckets[i] += sum.breakBuckets?.[i] || 0;
    metrics.deepWorkSec = sum.deepWorkSec || 0;
    metrics.taskSwitches = sum.contextSwitches || 0;
  }

  const totalWorkSec = rangeDays.reduce((sum, d) => sum + (curPeriod.workSecByDay.get(d) || 0), 0);
  const prevWorkSec = previousRangeDays.reduce((sum, d) => sum + (prevPeriod.workSecByDay.get(d) || 0), 0);

  const active = store.activeSession;
  const activeMatches = Boolean(
    active &&
      query.anchorDay === formatDayKey(query.nowMs, diffMs) &&
      rangeSet.has(query.anchorDay) &&
      matchesFilters(active.taskId, active.projectId, ctx),
  );
  const liveElapsedSec = activeMatches && active ? Math.max(0, Math.round((query.nowMs - active.startMs) / 1000)) : 0;

  const curAvg = computeActiveAverage(rangeDays, curPeriod.workSecByDay, config);
  const prevAvg = computeActiveAverage(previousRangeDays, prevPeriod.workSecByDay, config);

  const monthDays = getRangeDays('month', query.anchorDay).current;
  const calWork = sumPeriodWorkSec(monthDays, sessionWorkByDay, ctx);
  const calCells: Array<[string, number]> = monthDays.map((d) => [d, Math.round((calWork.workSecByDay.get(d) || 0) / 60)]);
  const calMaxMin = calCells.reduce((max, [, m]) => Math.max(max, m), 60);

  const deepThresholdSec = config.deepWorkThresholdMinutes * 60;
  const estimateAccuracy = buildEstimateAccuracy(rangeDays, ctx);
  const topTasks = buildTopTasks(rangeDays, sortedWork, sessionWorkByDay, ctx);
  const completedTasksCount = leafTasks.filter((t) => {
    if (!t.doneOn || !matchesFilters(t.id, t.projectId || '', ctx)) return false;
    return rangeSet.has(formatDayKey(t.doneOn, diffMs));
  }).length;
  const habits = buildHabitAnalytics(store, sp, rangeDays, curPeriod.workSecByDay, query.anchorDay);
  const markdownReport = buildMarkdownReport({
    tab: query.tab,
    rangeDays,
    totalWorkSec: totalWorkSec + liveElapsedSec,
    avgDailyMin: curAvg.avgDailyMin,
    activeDays: curAvg.activeDays,
    totalBreakSec,
    breakCount: totalBreakCount,
    deepWorkPct: metrics.deepWorkPct,
    taskSwitches: metrics.taskSwitches,
    estimateVariancePct: estimateAccuracy.overallVariancePct,
    estimateCount: estimateAccuracy.items.length,
    completedTasksCount,
    topItems: topTasks.items,
    habits: habits.items,
  });

  return {
    rangeDays,
    previousRangeDays,
    hasDailyOnlyDays: curPeriod.dailyOnlyDays.length > 0,
    dailyOnlyDayCount: curPeriod.dailyOnlyDays.length,
    hasSessionData: sortedWork.length > 0 || activeMatches,
    totals: {
      workSec: totalWorkSec + liveElapsedSec,
      breakSec: totalBreakSec,
      breakCount: totalBreakCount,
      avgBreakSec: totalBreakCount > 0 ? Math.round(totalBreakSec / totalBreakCount) : 0,
      sessionCount: sortedWork.length,
      avgSessionSec: metrics.avgSessionSec,
      avgDailyMin: curAvg.avgDailyMin,
      activeDays: curAvg.activeDays,
      totalDays: rangeDays.length,
    },
    insights: {
      taskSwitches: metrics.taskSwitches,
      projectSwitches: metrics.projectSwitches,
      switchesPerHour: metrics.switchesPerHour,
      longestSessionSec: metrics.longestSessionSec,
      deepWorkSec: metrics.deepWorkSec,
      deepWorkPct: metrics.deepWorkPct,
      callouts: buildCallouts(sortedWork, metrics, curPeriod.dailyOnlyDays.length, config),
      periodComparison: {
        currentWorkSec: totalWorkSec,
        previousWorkSec: prevWorkSec,
        workDeltaPct: prevWorkSec > 0 ? Math.round(((totalWorkSec - prevWorkSec) / prevWorkSec) * 100) : null,
        currentBreakSec: totalBreakSec,
        previousBreakSec: prevBreakSec,
        currentAvgDailyMin: curAvg.avgDailyMin,
        previousAvgDailyMin: prevAvg.avgDailyMin,
        activeDays: curAvg.activeDays,
        totalDays: rangeDays.length,
        onlyActiveDaysUsed: config.onlyActiveDaysInAverages,
        minActiveDayMinutes: config.minActiveDayMinutes,
      },
      workdaySpan: buildWorkdaySpan(rangeDays, curPeriod.workSecByDay, sortedWork, spMeta, ctx),
      completedTasksCount,
      markdownReport,
    },
    charts: {
      gantt: buildGanttData(rangeDays, filteredSessions, breaksInRange, activeMatches, ctx),
      dailyBars: buildDailyBars(rangeDays, curPeriod.dailyOnlyDays, sortedWork, sessionWorkByDay, ctx),
      sessionHistogram: { title: 'Session Length Distribution', labels: SESSION_BUCKET_LABELS, counts: metrics.buckets, unit: 'sessions' },
      breakHistogram: { title: 'Break Length Distribution', labels: BREAK_BUCKET_LABELS, counts: breakBuckets, unit: 'breaks' },
      hourHeatmap: buildHourHeatmap(rangeDays, sortedWork, ctx),
      estimateAccuracy,
      monthCalendar: { month: monthKey, cells: calCells, maxMinutes: calMaxMin },
      focusTrend: buildFocusTrend(rangeDays, sortedWork, config, diffMs, query.tab === 'year'),
      topTasks,
      fatigueCurve: buildFatigueCurve(sortedWork, breaksInRange, deepThresholdSec),
      focusRatio: buildFocusRatio(sortedWork, totalBreakSec, sessionsInRange, deepThresholdSec),
      workdayDrift: buildWorkdayDrift(rangeDays, sortedWork, spMeta, diffMs),
      yearOverview: buildYearOverview(query.anchorDay.slice(0, 4), store, sessionWorkByDay, ctx),
      habits,
    },
    activityLog: buildActivityLog(sessionsInRange, breaksInRange, activeMatches, ctx),
  };
}
