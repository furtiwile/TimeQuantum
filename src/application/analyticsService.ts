import {
  BREAK_BUCKET_EDGES_SEC,
  MergedStoreData,
  PluginConfig,
  SESSION_IDX,
  SESSION_KIND,
  SessionTuple,
} from '../domain/types';
import type { AnalyticsQuery, AnalyticsResult, SpDataInput } from '../domain/interfaces';
import { bucketIndex } from '../domain/config';
import { formatDayKey, getRangeDays } from '../domain/time';
import {
  createContiguousDayMatcher,
  findSortedRangeBounds,
  getOrBuildSpIndex,
  rangeTimeBoundsSec,
} from './analytics/indexing';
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
  sumBothPeriodsWorkSec,
  sumHybridBreakSec,
} from './analytics/shared';
import {
  buildDailyBars,
  buildGanttData,
  buildHourHeatmap,
} from './analytics/timelineBuilders';
import {
  buildActivityLog,
  buildWorkdayDrift,
  buildWorkdaySpan,
} from './analytics/workdayBuilders';
import {
  buildEstimateAccuracy,
  buildFatigueCurve,
  buildFocusRatio,
  buildFocusTrend,
  buildTopTasks,
  buildWeeklyTrend,
  buildYearOverview,
} from './analytics/insightBuilders';
import { buildCallouts } from './analytics/calloutBuilders';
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
  const spIndex = getOrBuildSpIndex(sp);
  const ctx: LookupContext = {
    store,
    sp,
    config,
    query,
    allById: spIndex.allById,
    leafTasks: spIndex.leafTasks,
    projectById: spIndex.projectById,
    tagById: spIndex.tagById,
    workingTagSet: new Set(query.workingTagIds || []),
    nonWorkingTagSet: new Set(query.nonWorkingTagIds || []),
    workingProjectSet: new Set(query.workingProjectIds || []),
    nonWorkingProjectSet: new Set(query.nonWorkingProjectIds || []),
    filterCache: new Map(),
    statusCache: new Map(),
    bucketCache: new Map(),
  };

  const workMode = query.selectedWorkMode || 'all';
  const noActiveFilters =
    workMode === 'all' &&
    query.selectedProjectId === 'all' &&
    query.selectedTagId === 'all';
  const filterSig = noActiveFilters
    ? ''
    : [
        workMode,
        query.selectedProjectId,
        query.selectedTagId,
        query.defaultWorkClassification || 'working',
        query.workTagConflictRule || 'working_wins',
        (query.workingTagIds || []).join(','),
        (query.nonWorkingTagIds || []).join(','),
        (query.workingProjectIds || []).join(','),
        (query.nonWorkingProjectIds || []).join(','),
      ].join('\0');
  const cachedFilter = filterSig ? spIndex.filterCache.get(filterSig) : undefined;
  const reuseFilter = cachedFilter && cachedFilter.taskTagsRef === store.taskTags;
  if (reuseFilter && cachedFilter) {
    ctx.statusCache = cachedFilter.statusCache;
    ctx.matchingLeafTasks = cachedFilter.matchingLeafTasks;
  } else if (noActiveFilters) {
    ctx.matchingLeafTasks = spIndex.leafTasks;
  } else {
    const filtered = spIndex.leafTasks.filter((t) => matchesFilters(t.id, t.projectId || '', ctx));
    ctx.matchingLeafTasks = filtered;
    if (spIndex.filterCache.size >= 8) {
      const oldestKey = spIndex.filterCache.keys().next().value;
      if (oldestKey !== undefined) spIndex.filterCache.delete(oldestKey);
    }
    spIndex.filterCache.set(filterSig, {
      taskTagsRef: store.taskTags,
      matchingLeafTasks: filtered,
      statusCache: ctx.statusCache!,
    });
  }

  const effectivePeriod =
    query.tab === 'activity' || query.tab === 'habits'
      ? query.period || 'month'
      : query.tab;
  const { current: rangeDays, previous: previousRangeDays } = getRangeDays(effectivePeriod, query.anchorDay);
  const rangeSet = new Set(rangeDays);
  const prevSet = new Set(previousRangeDays);
  const allDaysSet = new Set([...rangeDays, ...previousRangeDays]);
  const diffMs = query.startOfNextDayDiffMs;

  const [curMinSec, curMaxSec] = rangeTimeBoundsSec(rangeDays, diffMs);
  const [prevMinSec, prevMaxSec] = rangeTimeBoundsSec(previousRangeDays, diffMs);
  const winMinSec = Math.min(curMinSec, prevMinSec);
  const winMaxSec = Math.max(curMaxSec, prevMaxSec);
  const bounds = findSortedRangeBounds(store.sessions, winMinSec, winMaxSec);
  const scanStart = bounds ? bounds[0] : 0;
  const scanEnd = bounds ? bounds[1] : store.sessions.length;

  const sessionsInRange: SessionTuple[] = [];
  const sessionsInPrev: SessionTuple[] = [];
  const workEntries: Array<{ s: SessionTuple; d: string }> = [];
  let workNeedsSort = false;
  let lastWorkStartSec = -Infinity;
  const sessionWorkByDay = new Map<string, number>();

  for (let i = scanStart; i < scanEnd; i++) {
    const s = store.sessions[i];
    const startSec = s[SESSION_IDX.START_SEC];
    if (!bounds && (startSec < winMinSec || startSec > winMaxSec)) continue;
    const isBreak = s[SESSION_IDX.KIND] === SESSION_KIND.BREAK;
    if (!isBreak && !noActiveFilters && !matchesFilters(s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], ctx)) continue;
    const d = formatDayKey(startSec * 1000, diffMs);
    if (rangeSet.has(d)) {
      sessionsInRange.push(s);
      if (s[SESSION_IDX.KIND] === SESSION_KIND.WORK) {
        if (startSec < lastWorkStartSec) workNeedsSort = true;
        lastWorkStartSec = startSec;
        workEntries.push({ s, d });
        sessionWorkByDay.set(d, (sessionWorkByDay.get(d) || 0) + s[SESSION_IDX.DURATION_SEC]);
      }
    } else if (prevSet.has(d)) {
      sessionsInPrev.push(s);
      if (s[SESSION_IDX.KIND] === SESSION_KIND.WORK) {
        sessionWorkByDay.set(d, (sessionWorkByDay.get(d) || 0) + s[SESSION_IDX.DURATION_SEC]);
      }
    }
  }

  if (workNeedsSort) {
    workEntries.sort((a, b) => a.s[SESSION_IDX.START_SEC] - b.s[SESSION_IDX.START_SEC]);
  }
  const sortedWork: SessionTuple[] = [];
  const sortedWorkDayKeys: string[] = [];
  const workByDay = new Map<string, SessionTuple[]>();
  for (let i = 0; i < workEntries.length; i++) {
    const { s, d } = workEntries[i];
    sortedWork.push(s);
    sortedWorkDayKeys.push(d);
    let bucket = workByDay.get(d);
    if (!bucket) {
      bucket = [];
      workByDay.set(d, bucket);
    }
    bucket.push(s);
  }

  const { current: curPeriod, previous: prevPeriod } = sumBothPeriodsWorkSec(
    rangeDays,
    previousRangeDays,
    sessionWorkByDay,
    ctx,
    allDaysSet,
  );
  const spMeta = collectSpDailyMeta(sp, allDaysSet, ctx);

  const breaksInRange = deriveHybridBreaks(sessionsInRange, config.maxBreakGapMinutes, diffMs);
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
  let prevBreakSec = sumHybridBreakSec(sessionsInPrev, config.maxBreakGapMinutes, diffMs);
  for (let i = 0; i < prevPeriod.dailyOnlyDays.length; i++) {
    prevBreakSec += Math.round((spMeta.breakSecByDay[prevPeriod.dailyOnlyDays[i]] || 0) / 1000);
  }

  const metrics = computeSessionMetrics(sortedWork, config, diffMs, sortedWorkDayKeys);
  let effectiveSessionCount = sortedWork.length;
  const monthKey = query.anchorDay.slice(0, 7);
  if (noActiveFilters && effectivePeriod === 'month' && sortedWork.length === 0 && store.summaries[monthKey]) {
    const sum = store.summaries[monthKey];
    for (let i = 0; i < metrics.buckets.length; i++) metrics.buckets[i] += sum.sessionBuckets?.[i] || 0;
    for (let i = 0; i < breakBuckets.length; i++) breakBuckets[i] += sum.breakBuckets?.[i] || 0;
    metrics.deepWorkSec = sum.deepWorkSec || 0;
    metrics.taskSwitches = sum.contextSwitches || 0;
    const sumWorkSec = sum.workSec || 0;
    if (sum.sessionCount > 0) effectiveSessionCount = sum.sessionCount;
    if (sumWorkSec > 0) {
      metrics.totalSec = sumWorkSec;
      metrics.deepWorkPct = Math.round((metrics.deepWorkSec / sumWorkSec) * 100);
      metrics.switchesPerHour = Number(((metrics.taskSwitches / sumWorkSec) * 3600).toFixed(1));
      if (effectiveSessionCount > 0) {
        metrics.avgSessionSec = Math.round(sumWorkSec / effectiveSessionCount);
      }
    }
    if (sum.breakSec > 0) totalBreakSec += sum.breakSec;
    if (sum.breakCount > 0) totalBreakCount += sum.breakCount;
  }

  const totalWorkSec = rangeDays.reduce((sum, d) => sum + (curPeriod.workSecByDay.get(d) || 0), 0);
  const prevWorkSec = previousRangeDays.reduce((sum, d) => sum + (prevPeriod.workSecByDay.get(d) || 0), 0);

  const todayStr = formatDayKey(query.nowMs, diffMs);
  const active = store.activeSession;
  const activeMatches = Boolean(
    active &&
      rangeSet.has(todayStr) &&
      matchesFilters(active.taskId, active.projectId, ctx),
  );
  const liveElapsedSec = activeMatches && active ? Math.max(0, Math.round((query.nowMs - active.startMs) / 1000)) : 0;

  const curAvg = computeActiveAverage(rangeDays, curPeriod.workSecByDay, config);
  const prevAvg = computeActiveAverage(previousRangeDays, prevPeriod.workSecByDay, config);
  const goalSec = config.dailyGoalMinutes * 60;
  const daysOnTarget = rangeDays.reduce((cnt, d) => cnt + ((curPeriod.workSecByDay.get(d) || 0) >= goalSec ? 1 : 0), 0);
  const targetDayCount =
    effectivePeriod === 'today'
      ? 1
      : effectivePeriod === 'week'
        ? 5
        : Math.max(1, curAvg.activeDays || Math.round((rangeDays.length * 5) / 7));
  const periodGoalMin = config.dailyGoalMinutes * targetDayCount;

  const isActivityTab = query.tab === 'activity';
  const isHabitsTab = query.tab === 'habits';
  const show = (key: keyof NonNullable<AnalyticsQuery['toggles']>): boolean =>
    query.toggles?.[key] ?? true;

  const needMonthCal = !isActivityTab && !isHabitsTab && query.tab === 'month' && show('showChartMonthCalendar');
  const calCells: Array<[string, number]> = needMonthCal
    ? getRangeDays('month', query.anchorDay).current.map((d) => [d, Math.round((curPeriod.workSecByDay.get(d) || 0) / 60)])
    : [];
  const calMaxMin = calCells.reduce((max, [, m]) => Math.max(max, m), 60);

  const deepThresholdSec = config.deepWorkThresholdMinutes * 60;
  const needEst = !isActivityTab && !isHabitsTab && show('showChartEstimateAccuracy');
  const estimateAccuracy = needEst
    ? buildEstimateAccuracy(rangeDays, ctx)
    : { items: [], overallVariancePct: 0 };
  const needTop = !isActivityTab && !isHabitsTab && show('showChartTopTasks');
  const topTasks = needTop
    ? buildTopTasks(rangeDays, sortedWork, sessionWorkByDay, ctx, workByDay)
    : { items: [], totalMin: 0 };
  let completedTasksCount = 0;
  const completedMatcher = createContiguousDayMatcher(rangeDays, diffMs, rangeSet);
  const matchingLeafTasks = ctx.matchingLeafTasks;
  for (let i = 0; i < matchingLeafTasks.length; i++) {
    const t = matchingLeafTasks[i];
    if (!t.doneOn) continue;
    if (completedMatcher.matches(Math.floor(t.doneOn / 1000))) completedTasksCount += 1;
  }
  const needHabits = isHabitsTab || (!isActivityTab && show('showChartHabits'));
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
      sessionCount: effectiveSessionCount,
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
      callouts:
        isActivityTab || isHabitsTab || !show('showInsightCallouts')
          ? []
          : buildCallouts(sortedWork, metrics, curPeriod.dailyOnlyDays.length, config, store.taskTitles, query.toggles, spIndex.allById),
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
      workdaySpan:
        isActivityTab || isHabitsTab
          ? {
              avgStartMin: null,
              avgEndMin: null,
              avgSpanMin: null,
              startStdDevMin: null,
              consistencyScore: null,
              eveningSpilloverSec: 0,
              daysSampled: 0,
            }
          : buildWorkdaySpan(rangeDays, curPeriod.workSecByDay, sortedWork, spMeta, ctx, todayStr, workByDay),
      completedTasksCount,
    },
    charts: {
      gantt: !isActivityTab && !isHabitsTab && show('showChartGantt')
        ? buildGanttData(rangeDays, sessionsInRange, breaksInRange, activeMatches, ctx)
        : { rows: [], segments: [], minMinute: 480, maxMinute: 1080, isLive: false },
      dailyBars: !isActivityTab && !isHabitsTab && show('showChartDailyBars')
        ? buildDailyBars(rangeDays, curPeriod.dailyOnlyDays, sortedWork, sessionWorkByDay, ctx, workByDay)
        : { days: rangeDays, series: [], goalMinutes: config.dailyGoalMinutes, dailyOnlyDays: [] },
      sessionHistogram: { title: 'Session Length Distribution', labels: SESSION_BUCKET_LABELS, counts: metrics.buckets, unit: 'sessions' },
      breakHistogram: { title: 'Break Length Distribution', labels: BREAK_BUCKET_LABELS, counts: breakBuckets, unit: 'breaks' },
      hourHeatmap: !isActivityTab && !isHabitsTab && show('showChartHourHeatmap')
        ? buildHourHeatmap(rangeDays, sortedWork, ctx)
        : { days: [], hours: [], cells: [], maxMinutes: 15 },
      estimateAccuracy,
      monthCalendar: { month: monthKey, cells: calCells, maxMinutes: calMaxMin },
      focusTrend: !isActivityTab && !isHabitsTab && show('showChartFocusTrend')
        ? buildFocusTrend(rangeDays, sortedWork, config, diffMs, query.tab === 'year', sortedWorkDayKeys)
        : { labels: [], deepWorkPct: [], avgSessionMin: [], switchesPerHr: [] },
      topTasks,
      fatigueCurve: !isActivityTab && !isHabitsTab && show('showChartFatigueCurve')
        ? buildFatigueCurve(sortedWork, breaksInRange, deepThresholdSec)
        : { hours: [], avgSessionMinByHour: [], sessionCountByHour: [], avgBreakAfterDeepMin: null, avgBreakAfterShallowMin: null },
      focusRatio: !isActivityTab && !isHabitsTab && show('showChartFocusRatio')
        ? buildFocusRatio(sortedWork, totalBreakSec, sessionsInRange, deepThresholdSec)
        : { deepWorkMin: 0, shallowWorkMin: 0, breakMin: 0, idleMin: 0 },
      workdayDrift: !isActivityTab && !isHabitsTab && show('showChartWorkdayDrift')
        ? buildWorkdayDrift(rangeDays, sortedWork, spMeta, diffMs, config.workdayDriftLines, todayStr, workByDay)
        : { labels: [], startMin: [], endMin: [], spanMin: [], startRefMin: null, endRefMin: null, startRefLabel: '', endRefLabel: '' },
      yearOverview: !isActivityTab && !isHabitsTab && query.tab === 'year' && show('showChartYearOverview')
        ? buildYearOverview(query.anchorDay.slice(0, 4), store, sessionWorkByDay, ctx, curPeriod.workSecByDay, rangeDays)
        : { year: query.anchorDay.slice(0, 4), months: [], monthTotalsMin: [], calendarCells: [], maxDayMin: 60 },
      weeklyTrend: !isActivityTab && !isHabitsTab && show('showChartWeeklyTrend')
        ? buildWeeklyTrend(query.anchorDay, store.sessions, ctx)
        : { weeks: [], avgWeeklyMin: 0, weeklyGoalMin: config.dailyGoalMinutes * 5 },
      habits,
      velocity:
        !isActivityTab && !isHabitsTab && show('showChartVelocity')
          ? buildVelocityData(store, rangeDays, diffMs, ctx)
          : { days: rangeDays, completedCounts: [], accuracyPctByDay: [], totalCompleted: 0, avgCycleHours: null },
      tagTrend:
        !isActivityTab && !isHabitsTab && show('showChartTagTrend')
          ? buildTagTrendData(store, sp, rangeDays, sortedWork, diffMs, spIndex.allById, sortedWorkDayKeys)
          : { days: rangeDays, series: [] },
      reschedule:
        !isActivityTab && !isHabitsTab && show('showChartReschedule')
          ? buildRescheduleRecurringData(store, rangeDays, diffMs, ctx)
          : { totalReschedules: 0, doneCount: 0, skippedCount: 0, missedCount: 0, recurringItems: [], rescheduleByDay: { days: rangeDays, counts: [] } },
      goalHistory:
        !isActivityTab && !isHabitsTab && show('showChartGoalHistory')
          ? buildGoalHistoryData(store, rangeDays, curPeriod.workSecByDay, config.dailyGoalMinutes)
          : { days: rangeDays, actualMin: [], goalMin: [], hitCount: 0, currentStreak: 0, bestStreak: 0 },
      deviceBreakdown:
        !isActivityTab && !isHabitsTab && show('showChartDeviceBreakdown')
          ? buildDeviceBreakdownData(store, rangeDays, diffMs, ctx)
          : { items: [], totalMin: 0 },
      planAdherence:
        !isActivityTab && !isHabitsTab && show('showChartPlanAdherence')
          ? buildPlanAdherenceData(store, rangeDays, diffMs, ctx)
          : { days: rangeDays, plannedCounts: [], completedPlannedCounts: [], unplannedCompletedCounts: [], adherencePct: null },
    },
    activityLog: isActivityTab ? buildActivityLog(sessionsInRange, breaksInRange, activeMatches, ctx) : [],
  };
}
