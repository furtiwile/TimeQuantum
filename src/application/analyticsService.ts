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
  buildWeeklyTrend,
  buildYearOverview,
} from './analytics/insightBuilders';
import { buildHabitAnalytics } from './analytics/habitsAnalytics';
import {
  buildDeviceBreakdownData,
  buildGoalHistoryData,
  buildPlanAdherenceData,
  buildRescheduleRecurringData,
  buildTagTrendData,
  buildVelocityData,
} from './analytics/telemetryAnalytics';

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

  const effectivePeriod =
    query.tab === 'activity' || query.tab === 'habits'
      ? query.period || 'month'
      : query.tab;
  const { current: rangeDays, previous: previousRangeDays } = getRangeDays(effectivePeriod, query.anchorDay);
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

  const todayStr = formatDayKey(query.nowMs, diffMs);
  const active = store.activeSession;
  const activeMatches = Boolean(
    active &&
      query.anchorDay === todayStr &&
      rangeSet.has(query.anchorDay) &&
      matchesFilters(active.taskId, active.projectId, ctx),
  );
  const liveElapsedSec = activeMatches && active ? Math.max(0, Math.round((query.nowMs - active.startMs) / 1000)) : 0;

  const curAvg = computeActiveAverage(rangeDays, curPeriod.workSecByDay, config);
  const prevAvg = computeActiveAverage(previousRangeDays, prevPeriod.workSecByDay, config);
  const goalSec = config.dailyGoalMinutes * 60;
  const daysOnTarget = rangeDays.reduce((cnt, d) => cnt + ((curPeriod.workSecByDay.get(d) || 0) >= goalSec ? 1 : 0), 0);
  const targetDayCount =
    query.tab === 'today' ? 1 : query.tab === 'week' ? 5 : Math.max(1, curAvg.activeDays || Math.round((rangeDays.length * 5) / 7));
  const periodGoalMin = config.dailyGoalMinutes * targetDayCount;

  const monthDays = getRangeDays('month', query.anchorDay).current;
  const isActivityTab = query.tab === 'activity';
  const isHabitsTab = query.tab === 'habits';
  const show = (key: keyof NonNullable<AnalyticsQuery['toggles']>): boolean =>
    query.toggles?.[key] ?? true;

  const needMonthCal = !isActivityTab && !isHabitsTab && query.tab === 'month' && show('showChartMonthCalendar');
  const calCells: Array<[string, number]> = needMonthCal
    ? (() => {
        const calWork = sumPeriodWorkSec(monthDays, sessionWorkByDay, ctx);
        return monthDays.map((d) => [d, Math.round((calWork.workSecByDay.get(d) || 0) / 60)]);
      })()
    : [];
  const calMaxMin = calCells.reduce((max, [, m]) => Math.max(max, m), 60);

  const deepThresholdSec = config.deepWorkThresholdMinutes * 60;
  const needEst = !isActivityTab && !isHabitsTab && (show('showChartEstimateAccuracy') || show('showInsightMarkdownReport'));
  const estimateAccuracy = needEst
    ? buildEstimateAccuracy(rangeDays, ctx)
    : { items: [], overallVariancePct: 0 };
  const needTop = !isActivityTab && !isHabitsTab && (show('showChartTopTasks') || show('showInsightMarkdownReport'));
  const topTasks = needTop
    ? buildTopTasks(rangeDays, sortedWork, sessionWorkByDay, ctx)
    : { items: [], totalMin: 0 };
  const completedTasksCount = leafTasks.filter((t) => {
    if (!t.doneOn || !matchesFilters(t.id, t.projectId || '', ctx)) return false;
    return rangeSet.has(formatDayKey(t.doneOn, diffMs));
  }).length;
  const needHabits = isHabitsTab || (!isActivityTab && (show('showChartHabits') || show('showInsightMarkdownReport')));
  const habits = needHabits
    ? buildHabitAnalytics(store, sp, rangeDays, curPeriod.workSecByDay, query.anchorDay, effectivePeriod)
    : {
        period: effectivePeriod,
        days: rangeDays,
        items: [],
        calendarCells: [],
        maxDayValue: 0,
        trendBuckets: [],
        trendKind: 'none' as const,
      };
  const needReport = !isActivityTab && !isHabitsTab && show('showInsightMarkdownReport');
  const markdownReport = needReport
    ? buildMarkdownReport({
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
      })
    : '';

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
      daysOnTarget,
      periodGoalMin,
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
      workdaySpan: buildWorkdaySpan(rangeDays, curPeriod.workSecByDay, sortedWork, spMeta, ctx, todayStr),
      completedTasksCount,
      markdownReport,
    },
    charts: {
      gantt: !isActivityTab && !isHabitsTab && show('showChartGantt')
        ? buildGanttData(rangeDays, filteredSessions, breaksInRange, activeMatches, ctx)
        : { rows: [], segments: [], minMinute: 480, maxMinute: 1080, isLive: false },
      dailyBars: !isActivityTab && !isHabitsTab && show('showChartDailyBars')
        ? buildDailyBars(rangeDays, curPeriod.dailyOnlyDays, sortedWork, sessionWorkByDay, ctx)
        : { days: rangeDays, series: [], goalMinutes: config.dailyGoalMinutes, dailyOnlyDays: [] },
      sessionHistogram: { title: 'Session Length Distribution', labels: SESSION_BUCKET_LABELS, counts: metrics.buckets, unit: 'sessions' },
      breakHistogram: { title: 'Break Length Distribution', labels: BREAK_BUCKET_LABELS, counts: breakBuckets, unit: 'breaks' },
      hourHeatmap: !isActivityTab && !isHabitsTab && show('showChartHourHeatmap')
        ? buildHourHeatmap(rangeDays, sortedWork, ctx)
        : { days: [], hours: [], cells: [], maxMinutes: 15 },
      estimateAccuracy,
      monthCalendar: { month: monthKey, cells: calCells, maxMinutes: calMaxMin },
      focusTrend: !isActivityTab && !isHabitsTab && show('showChartFocusTrend')
        ? buildFocusTrend(rangeDays, sortedWork, config, diffMs, query.tab === 'year')
        : { labels: [], deepWorkPct: [], avgSessionMin: [], switchesPerHr: [] },
      topTasks,
      fatigueCurve: !isActivityTab && !isHabitsTab && show('showChartFatigueCurve')
        ? buildFatigueCurve(sortedWork, breaksInRange, deepThresholdSec)
        : { hours: [], avgSessionMinByHour: [], sessionCountByHour: [], avgBreakAfterDeepMin: null, avgBreakAfterShallowMin: null },
      focusRatio: !isActivityTab && !isHabitsTab && show('showChartFocusRatio')
        ? buildFocusRatio(sortedWork, totalBreakSec, sessionsInRange, deepThresholdSec)
        : { deepWorkMin: 0, shallowWorkMin: 0, breakMin: 0, idleMin: 0 },
      workdayDrift: !isActivityTab && !isHabitsTab && show('showChartWorkdayDrift')
        ? buildWorkdayDrift(rangeDays, sortedWork, spMeta, diffMs, config.workdayDriftLines, todayStr)
        : { labels: [], startMin: [], endMin: [], spanMin: [], startRefMin: null, endRefMin: null, startRefLabel: '', endRefLabel: '' },
      yearOverview: !isActivityTab && !isHabitsTab && query.tab === 'year' && show('showChartYearOverview')
        ? buildYearOverview(query.anchorDay.slice(0, 4), store, sessionWorkByDay, ctx)
        : { year: query.anchorDay.slice(0, 4), months: [], monthTotalsMin: [], calendarCells: [], maxDayMin: 60 },
      weeklyTrend: !isActivityTab && !isHabitsTab && show('showChartWeeklyTrend')
        ? buildWeeklyTrend(query.anchorDay, filteredSessions, ctx)
        : { weeks: [], avgWeeklyMin: 0, weeklyGoalMin: config.dailyGoalMinutes * 5 },
      habits,
      velocity:
        !isActivityTab && !isHabitsTab && show('showChartVelocity')
          ? buildVelocityData(store, rangeDays, diffMs)
          : { days: rangeDays, completedCounts: [], accuracyPctByDay: [], totalCompleted: 0, avgCycleHours: null },
      tagTrend:
        !isActivityTab && !isHabitsTab && show('showChartTagTrend')
          ? buildTagTrendData(store, sp, rangeDays, sortedWork, diffMs)
          : { days: rangeDays, series: [] },
      reschedule:
        !isActivityTab && !isHabitsTab && show('showChartReschedule')
          ? buildRescheduleRecurringData(store, rangeDays, diffMs)
          : { totalReschedules: 0, doneCount: 0, skippedCount: 0, missedCount: 0, recurringItems: [], rescheduleByDay: { days: rangeDays, counts: [] } },
      goalHistory:
        !isActivityTab && !isHabitsTab && show('showChartGoalHistory')
          ? buildGoalHistoryData(store, rangeDays, curPeriod.workSecByDay, config.dailyGoalMinutes)
          : { days: rangeDays, actualMin: [], goalMin: [], hitCount: 0, currentStreak: 0, bestStreak: 0 },
      deviceBreakdown:
        !isActivityTab && !isHabitsTab && show('showChartDeviceBreakdown')
          ? buildDeviceBreakdownData(store, rangeDays, diffMs)
          : { items: [], totalMin: 0 },
      planAdherence:
        !isActivityTab && !isHabitsTab && show('showChartPlanAdherence')
          ? buildPlanAdherenceData(store, rangeDays, diffMs)
          : { days: rangeDays, plannedCounts: [], completedPlannedCounts: [], unplannedCompletedCounts: [], adherencePct: null },
    },
    activityLog: isActivityTab ? buildActivityLog(sessionsInRange, breaksInRange, activeMatches, ctx) : [],
  };
}
