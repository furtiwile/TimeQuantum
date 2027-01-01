import {
  BREAK_BUCKET_EDGES_SEC,
  MergedStoreData,
  PluginConfig,
  SESSION_BUCKET_EDGES_SEC,
  SESSION_IDX,
  SESSION_KIND,
  SessionTuple,
} from '../domain/types';
import type { AnalyticsQuery, AnalyticsResult, DerivedBreak, SpDataInput } from '../domain/interfaces';
import { bucketIndex, sessionKey } from '../domain/config';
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
  deriveHybridBreaksFromSorted,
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

function isBreakAdjacentToWork(b: DerivedBreak, dayWork: SessionTuple[] | undefined): boolean {
  if (!dayWork || dayWork.length === 0) return false;
  const bStart = b.startSec;
  const bEnd = bStart + b.durationSec;
  for (let i = 0; i < dayWork.length; i++) {
    const w = dayWork[i];
    const wStart = w[SESSION_IDX.START_SEC];
    const wEnd = wStart + w[SESSION_IDX.DURATION_SEC];
    if (Math.abs(wEnd - bStart) <= 5 || Math.abs(wStart - bEnd) <= 5) return true;
  }
  return false;
}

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

  const isActivityTab = query.tab === 'activity';
  const isHabitsTab = query.tab === 'habits';
  const show = (key: keyof NonNullable<AnalyticsQuery['toggles']>): boolean =>
    query.toggles?.[key] ?? true;

  const needPrev = !isActivityTab && !isHabitsTab && show('showInsightPeriodComparison');
  const needBreaks = !isHabitsTab;
  const needMetrics = !isActivityTab && !isHabitsTab;
  const needWorkdaySpan = !isActivityTab && !isHabitsTab && show('showInsightWorkdaySpan');
  const needCompletedTasks = !isActivityTab && !isHabitsTab;
  const needGantt = !isActivityTab && !isHabitsTab && show('showChartGantt');
  const needDailyBars = !isActivityTab && !isHabitsTab && show('showChartDailyBars');
  const needHeatmap = !isActivityTab && !isHabitsTab && show('showChartHourHeatmap');
  const needEst = !isActivityTab && !isHabitsTab && show('showChartEstimateAccuracy');
  const needTop = !isActivityTab && !isHabitsTab && show('showChartTopTasks');
  const needFocusTrend = !isActivityTab && !isHabitsTab && show('showChartFocusTrend');
  const needFatigue = !isActivityTab && !isHabitsTab && show('showChartFatigueCurve');
  const needFocusRatio = !isActivityTab && !isHabitsTab && show('showChartFocusRatio');
  const needDrift = !isActivityTab && !isHabitsTab && show('showChartWorkdayDrift');
  const needYearOverview = !isActivityTab && !isHabitsTab && query.tab === 'year' && show('showChartYearOverview');
  const needWeeklyTrend = !isActivityTab && !isHabitsTab && show('showChartWeeklyTrend');
  const needHabits = isHabitsTab || (!isActivityTab && show('showChartHabits'));
  const needMonthCal = !isActivityTab && !isHabitsTab && query.tab === 'month' && show('showChartMonthCalendar');
  const needCallouts = !isActivityTab && !isHabitsTab && show('showInsightCallouts');
  const needVelocity = !isActivityTab && !isHabitsTab && show('showChartVelocity');
  const needTagTrend = !isActivityTab && !isHabitsTab && show('showChartTagTrend');
  const needReschedule = !isActivityTab && !isHabitsTab && show('showChartReschedule');
  const needGoalHistory = !isActivityTab && !isHabitsTab && show('showChartGoalHistory');
  const needDeviceBreakdown = !isActivityTab && !isHabitsTab && show('showChartDeviceBreakdown');
  const needPlanAdherence = !isActivityTab && !isHabitsTab && show('showChartPlanAdherence');
  const needSpMeta = needBreaks || needWorkdaySpan || needDrift;

  const effectivePeriod =
    query.tab === 'activity' || query.tab === 'habits'
      ? query.period || 'month'
      : query.tab;
  const { current: rangeDays, previous: previousRangeDays } = getRangeDays(effectivePeriod, query.anchorDay);
  const rangeSet = new Set(rangeDays);
  const prevSet = needPrev ? new Set(previousRangeDays) : null;
  const allDaysSet = prevSet ? new Set([...rangeDays, ...previousRangeDays]) : rangeSet;
  const diffMs = query.startOfNextDayDiffMs;
  const todayStr = formatDayKey(query.nowMs, diffMs);

  const [curMinSec, curMaxSec] = rangeTimeBoundsSec(rangeDays, diffMs);
  let winMinSec = curMinSec;
  let winMaxSec = curMaxSec;
  if (needPrev) {
    const [prevMinSec, prevMaxSec] = rangeTimeBoundsSec(previousRangeDays, diffMs);
    winMinSec = Math.min(curMinSec, prevMinSec);
    winMaxSec = Math.max(curMaxSec, prevMaxSec);
  }
  const bounds = findSortedRangeBounds(store.sessions, winMinSec, winMaxSec);
  const scanStart = bounds ? bounds[0] : 0;
  const scanEnd = bounds ? bounds[1] : store.sessions.length;

  const sessionsInRange: SessionTuple[] = [];
  const sessionsInPrev: SessionTuple[] = [];
  const workEntries: Array<{ s: SessionTuple; d: string }> = [];
  const unfilteredWorkEntries: Array<{ s: SessionTuple; d: string }> = noActiveFilters ? workEntries : [];
  const explicitBreaksInRange: DerivedBreak[] = [];
  const prevUnfilteredWorkEntries: Array<{ s: SessionTuple; d: string }> = [];
  const prevExplicitBreaks: DerivedBreak[] = [];
  const prevFilteredWorkByDay = needPrev && !noActiveFilters ? new Map<string, SessionTuple[]>() : null;
  let workNeedsSort = false;
  let lastWorkStartSec = -Infinity;
  let unfilteredNeedsSort = false;
  let lastUnfilteredStartSec = -Infinity;
  let prevUnfilteredNeedsSort = false;
  let lastPrevUnfilteredStartSec = -Infinity;
  const sessionWorkByDay = new Map<string, number>();

  for (let i = scanStart; i < scanEnd; i++) {
    const s = store.sessions[i];
    const startSec = s[SESSION_IDX.START_SEC];
    if (!bounds && (startSec < winMinSec || startSec > winMaxSec)) continue;
    const kind = s[SESSION_IDX.KIND];
    const isBreak = kind === SESSION_KIND.BREAK;
    const isWork = kind === SESSION_KIND.WORK;
    const d = formatDayKey(startSec * 1000, diffMs);

    if (rangeSet.has(d)) {
      if (isBreak) {
        if (needBreaks) {
          explicitBreaksInRange.push({
            startSec,
            durationSec: s[SESSION_IDX.DURATION_SEC],
            dayKey: d,
            explicit: true,
            sessionKey: sessionKey(s),
          });
        }
        if (noActiveFilters) sessionsInRange.push(s);
        continue;
      }
      if (isWork && !noActiveFilters) {
        if (startSec < lastUnfilteredStartSec) unfilteredNeedsSort = true;
        lastUnfilteredStartSec = startSec;
        unfilteredWorkEntries.push({ s, d });
      }
      if (!noActiveFilters && !matchesFilters(s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], ctx)) continue;
      sessionsInRange.push(s);
      if (isWork) {
        if (startSec < lastWorkStartSec) workNeedsSort = true;
        lastWorkStartSec = startSec;
        workEntries.push({ s, d });
        sessionWorkByDay.set(d, (sessionWorkByDay.get(d) || 0) + s[SESSION_IDX.DURATION_SEC]);
      }
    } else if (prevSet && prevSet.has(d)) {
      if (isBreak) {
        if (noActiveFilters) {
          sessionsInPrev.push(s);
        } else {
          prevExplicitBreaks.push({
            startSec,
            durationSec: s[SESSION_IDX.DURATION_SEC],
            dayKey: d,
            explicit: true,
            sessionKey: sessionKey(s),
          });
        }
        continue;
      }
      if (isWork) {
        if (noActiveFilters) {
          sessionsInPrev.push(s);
          sessionWorkByDay.set(d, (sessionWorkByDay.get(d) || 0) + s[SESSION_IDX.DURATION_SEC]);
        } else {
          if (startSec < lastPrevUnfilteredStartSec) prevUnfilteredNeedsSort = true;
          lastPrevUnfilteredStartSec = startSec;
          prevUnfilteredWorkEntries.push({ s, d });
          if (matchesFilters(s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], ctx)) {
            sessionWorkByDay.set(d, (sessionWorkByDay.get(d) || 0) + s[SESSION_IDX.DURATION_SEC]);
            let bucket = prevFilteredWorkByDay!.get(d);
            if (!bucket) {
              bucket = [];
              prevFilteredWorkByDay!.set(d, bucket);
            }
            bucket.push(s);
          }
        }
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

  const active = store.activeSession;
  const activeMatches = Boolean(
    active &&
      rangeSet.has(todayStr) &&
      matchesFilters(active.taskId, active.projectId, ctx),
  );
  const liveElapsedSec =
    activeMatches && active ? Math.max(0, Math.round((query.nowMs - active.startMs) / 1000)) : 0;
  if (liveElapsedSec > 0) {
    sessionWorkByDay.set(todayStr, (sessionWorkByDay.get(todayStr) || 0) + liveElapsedSec);
  }

  const { current: curPeriod, previous: prevPeriod } = sumBothPeriodsWorkSec(
    rangeDays,
    needPrev ? previousRangeDays : [],
    sessionWorkByDay,
    ctx,
    allDaysSet,
  );
  const spMeta = needSpMeta
    ? collectSpDailyMeta(sp, allDaysSet, ctx)
    : { breakSecByDay: {}, breakNrByDay: {}, workStartByDay: {}, workEndByDay: {} };

  let breaksInRange: DerivedBreak[] = [];
  if (needBreaks) {
    if (noActiveFilters) {
      breaksInRange = deriveHybridBreaksFromSorted(
        sortedWork,
        sortedWorkDayKeys,
        explicitBreaksInRange,
        config.maxBreakGapMinutes,
        diffMs,
      );
    } else {
      if (unfilteredNeedsSort) {
        unfilteredWorkEntries.sort((a, b) => a.s[SESSION_IDX.START_SEC] - b.s[SESSION_IDX.START_SEC]);
      }
      const unfilteredWork: SessionTuple[] = new Array(unfilteredWorkEntries.length);
      const unfilteredDayKeys: string[] = new Array(unfilteredWorkEntries.length);
      for (let i = 0; i < unfilteredWorkEntries.length; i++) {
        unfilteredWork[i] = unfilteredWorkEntries[i].s;
        unfilteredDayKeys[i] = unfilteredWorkEntries[i].d;
      }
      const rawBreaks = deriveHybridBreaksFromSorted(
        unfilteredWork,
        unfilteredDayKeys,
        explicitBreaksInRange,
        config.maxBreakGapMinutes,
        diffMs,
      );
      breaksInRange = rawBreaks.filter((b) => isBreakAdjacentToWork(b, workByDay.get(b.dayKey)));
    }
  }

  const breakBuckets = new Array(BREAK_BUCKET_EDGES_SEC.length + 1).fill(0);
  let totalBreakSec = 0;
  let totalBreakCount = 0;

  if (needBreaks) {
    for (let i = 0; i < breaksInRange.length; i++) {
      const b = breaksInRange[i];
      totalBreakSec += b.durationSec;
      totalBreakCount += 1;
      breakBuckets[bucketIndex(b.durationSec, BREAK_BUCKET_EDGES_SEC)] += 1;
    }
    for (let i = 0; i < curPeriod.dailyOnlyDays.length; i++) {
      const d = curPeriod.dailyOnlyDays[i];
      const ms = spMeta.breakSecByDay[d] || 0;
      if (ms > 0) {
        totalBreakSec += Math.round(ms / 1000);
        totalBreakCount += Math.max(1, spMeta.breakNrByDay[d] || 0);
      }
    }
  }

  const todayIdx = rangeDays.indexOf(todayStr);
  const isPaced =
    needPrev &&
    (effectivePeriod === 'month' || effectivePeriod === 'year') &&
    todayIdx >= 0 &&
    todayIdx < rangeDays.length - 1;
  const pacedDays = isPaced ? todayIdx + 1 : rangeDays.length;
  const cmpCurDays = isPaced ? rangeDays.slice(0, pacedDays) : rangeDays;
  const cmpPrevDays = isPaced ? previousRangeDays.slice(0, pacedDays) : previousRangeDays;
  const cmpCurSet = isPaced ? new Set(cmpCurDays) : null;
  const cmpPrevSet = isPaced ? new Set(cmpPrevDays) : null;

  let prevBreakSec = 0;
  if (needPrev) {
    if (noActiveFilters && !isPaced) {
      prevBreakSec = sumHybridBreakSec(sessionsInPrev, config.maxBreakGapMinutes, diffMs);
      for (let i = 0; i < prevPeriod.dailyOnlyDays.length; i++) {
        prevBreakSec += Math.round((spMeta.breakSecByDay[prevPeriod.dailyOnlyDays[i]] || 0) / 1000);
      }
    } else {
      let prevBreaks: DerivedBreak[];
      if (noActiveFilters) {
        prevBreaks = deriveHybridBreaks(sessionsInPrev, config.maxBreakGapMinutes, diffMs);
      } else {
        if (prevUnfilteredNeedsSort) {
          prevUnfilteredWorkEntries.sort((a, b) => a.s[SESSION_IDX.START_SEC] - b.s[SESSION_IDX.START_SEC]);
        }
        const prevUnfWork: SessionTuple[] = new Array(prevUnfilteredWorkEntries.length);
        const prevUnfDays: string[] = new Array(prevUnfilteredWorkEntries.length);
        for (let i = 0; i < prevUnfilteredWorkEntries.length; i++) {
          prevUnfWork[i] = prevUnfilteredWorkEntries[i].s;
          prevUnfDays[i] = prevUnfilteredWorkEntries[i].d;
        }
        prevBreaks = deriveHybridBreaksFromSorted(
          prevUnfWork,
          prevUnfDays,
          prevExplicitBreaks,
          config.maxBreakGapMinutes,
          diffMs,
        ).filter((b) => isBreakAdjacentToWork(b, prevFilteredWorkByDay!.get(b.dayKey)));
      }
      for (let i = 0; i < prevBreaks.length; i++) {
        const b = prevBreaks[i];
        if (!cmpPrevSet || cmpPrevSet.has(b.dayKey)) prevBreakSec += b.durationSec;
      }
      for (let i = 0; i < prevPeriod.dailyOnlyDays.length; i++) {
        const d = prevPeriod.dailyOnlyDays[i];
        if (!cmpPrevSet || cmpPrevSet.has(d)) {
          prevBreakSec += Math.round((spMeta.breakSecByDay[d] || 0) / 1000);
        }
      }
    }
  }

  const metrics = needMetrics
    ? computeSessionMetrics(sortedWork, config, diffMs, sortedWorkDayKeys)
    : {
        buckets: new Array(SESSION_BUCKET_EDGES_SEC.length + 1).fill(0),
        deepWorkSec: 0,
        longestSessionSec: 0,
        taskSwitches: 0,
        projectSwitches: 0,
        totalSec: 0,
        avgSessionSec: 0,
        deepWorkPct: 0,
        switchesPerHour: 0,
      };
  let effectiveSessionCount = sortedWork.length;
  let totalWorkSec = 0;
  for (let i = 0; i < rangeDays.length; i++) {
    totalWorkSec += curPeriod.workSecByDay.get(rangeDays[i]) || 0;
  }
  const preSummaryTotalWorkSec = totalWorkSec;
  let hasSummaryFallback = false;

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
      hasSummaryFallback = true;
      metrics.totalSec = sumWorkSec;
      metrics.deepWorkPct = Math.round((metrics.deepWorkSec / sumWorkSec) * 100);
      metrics.switchesPerHour = Number(((metrics.taskSwitches / sumWorkSec) * 3600).toFixed(1));
      if (effectiveSessionCount > 0) {
        metrics.avgSessionSec = Math.round(sumWorkSec / effectiveSessionCount);
      }
      if (sumWorkSec > totalWorkSec) {
        totalWorkSec = sumWorkSec;
      }
    }
    if (sum.breakSec > 0) totalBreakSec += sum.breakSec;
    if (sum.breakCount > 0) totalBreakCount += sum.breakCount;
  }

  let curAvg = computeActiveAverage(rangeDays, curPeriod.workSecByDay, config, todayStr);
  if (hasSummaryFallback && totalWorkSec > preSummaryTotalWorkSec) {
    let elapsedDays = 0;
    for (let i = 0; i < rangeDays.length; i++) {
      if (rangeDays[i] <= todayStr) elapsedDays += 1;
    }
    const denom = config.onlyActiveDaysInAverages
      ? (curAvg.activeDays > 0 ? curAvg.activeDays : elapsedDays)
      : elapsedDays;
    if (denom > 0) {
      curAvg = { ...curAvg, avgDailyMin: Math.round(totalWorkSec / 60 / denom) };
    }
  }

  let cmpCurWorkSec = totalWorkSec;
  let cmpPrevWorkSec = 0;
  let cmpCurBreakSec = totalBreakSec;
  let cmpCurAvg = curAvg;
  let cmpPrevAvg = { activeDays: 0, avgDailyMin: 0 };

  if (needPrev) {
    if (isPaced) {
      cmpCurWorkSec = 0;
      for (let i = 0; i < cmpCurDays.length; i++) {
        cmpCurWorkSec += curPeriod.workSecByDay.get(cmpCurDays[i]) || 0;
      }
      if (hasSummaryFallback && totalWorkSec > cmpCurWorkSec) {
        cmpCurWorkSec = totalWorkSec;
      }
      cmpCurBreakSec = 0;
      for (let i = 0; i < breaksInRange.length; i++) {
        if (cmpCurSet!.has(breaksInRange[i].dayKey)) cmpCurBreakSec += breaksInRange[i].durationSec;
      }
      for (let i = 0; i < curPeriod.dailyOnlyDays.length; i++) {
        const d = curPeriod.dailyOnlyDays[i];
        if (cmpCurSet!.has(d)) cmpCurBreakSec += Math.round((spMeta.breakSecByDay[d] || 0) / 1000);
      }
      cmpCurAvg = computeActiveAverage(cmpCurDays, curPeriod.workSecByDay, config, todayStr);
      if (hasSummaryFallback && cmpCurWorkSec > preSummaryTotalWorkSec) {
        const denom = config.onlyActiveDaysInAverages
          ? (cmpCurAvg.activeDays > 0 ? cmpCurAvg.activeDays : cmpCurDays.length)
          : cmpCurDays.length;
        if (denom > 0) {
          cmpCurAvg = { ...cmpCurAvg, avgDailyMin: Math.round(cmpCurWorkSec / 60 / denom) };
        }
      }
    }
    for (let i = 0; i < cmpPrevDays.length; i++) {
      cmpPrevWorkSec += prevPeriod.workSecByDay.get(cmpPrevDays[i]) || 0;
    }
    cmpPrevAvg = computeActiveAverage(cmpPrevDays, prevPeriod.workSecByDay, config);
  }

  const goalSec = config.dailyGoalMinutes * 60;
  const daysOnTarget = rangeDays.reduce((cnt, d) => cnt + ((curPeriod.workSecByDay.get(d) || 0) >= goalSec ? 1 : 0), 0);
  const targetDayCount =
    effectivePeriod === 'today'
      ? 1
      : effectivePeriod === 'week'
        ? 5
        : Math.max(1, Math.round((rangeDays.length * 5) / 7));
  const periodGoalMin = config.dailyGoalMinutes * targetDayCount;

  const calCells: Array<[string, number]> = needMonthCal
    ? rangeDays.map((d) => [d, Math.round((curPeriod.workSecByDay.get(d) || 0) / 60)])
    : [];
  const calMaxMin = calCells.reduce((max, [, m]) => Math.max(max, m), 60);

  const deepThresholdSec = config.deepWorkThresholdMinutes * 60;
  const estimateAccuracy = needEst
    ? buildEstimateAccuracy(rangeDays, ctx)
    : { items: [], overallVariancePct: 0 };
  const topTasks = needTop
    ? buildTopTasks(rangeDays, sortedWork, sessionWorkByDay, ctx, workByDay, curPeriod.dailyOnlyDays)
    : { items: [], totalMin: 0 };

  let completedTasksCount = 0;
  if (needCompletedTasks) {
    const completedMatcher = createContiguousDayMatcher(rangeDays, diffMs, rangeSet);
    const matchingLeafTasks = ctx.matchingLeafTasks ?? [];
    for (let i = 0; i < matchingLeafTasks.length; i++) {
      const t = matchingLeafTasks[i];
      if (!t.doneOn) continue;
      if (completedMatcher.matches(Math.floor(t.doneOn / 1000))) completedTasksCount += 1;
    }
  }

  const habits = needHabits
    ? buildHabitAnalytics(store, sp, rangeDays, curPeriod.workSecByDay, query.anchorDay, effectivePeriod, todayStr)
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
    hasSessionData: sortedWork.length > 0 || activeMatches || hasSummaryFallback,
    totals: {
      workSec: totalWorkSec,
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
      callouts: !needCallouts
        ? []
        : buildCallouts(sortedWork, metrics, curPeriod.dailyOnlyDays.length, config, store.taskTitles, query.toggles, spIndex.allById, diffMs),
      periodComparison: {
        currentWorkSec: cmpCurWorkSec,
        previousWorkSec: cmpPrevWorkSec,
        workDeltaPct: cmpPrevWorkSec > 0 ? Math.round(((cmpCurWorkSec - cmpPrevWorkSec) / cmpPrevWorkSec) * 100) : null,
        currentBreakSec: cmpCurBreakSec,
        previousBreakSec: prevBreakSec,
        currentAvgDailyMin: cmpCurAvg.avgDailyMin,
        previousAvgDailyMin: cmpPrevAvg.avgDailyMin,
        activeDays: cmpCurAvg.activeDays,
        totalDays: cmpCurDays.length,
        onlyActiveDaysUsed: config.onlyActiveDaysInAverages,
        minActiveDayMinutes: config.minActiveDayMinutes,
        ...(isPaced ? { isPaced: true, pacedDays } : {}),
      },
      workdaySpan: !needWorkdaySpan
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
      gantt: needGantt
        ? buildGanttData(rangeDays, sessionsInRange, breaksInRange, activeMatches, ctx)
        : { rows: [], segments: [], minMinute: 480, maxMinute: 1080, isLive: false },
      dailyBars: needDailyBars
        ? buildDailyBars(rangeDays, curPeriod.dailyOnlyDays, sortedWork, sessionWorkByDay, ctx, workByDay)
        : { days: rangeDays, series: [], goalMinutes: config.dailyGoalMinutes, dailyOnlyDays: [] },
      sessionHistogram: { title: 'Session Length Distribution', labels: SESSION_BUCKET_LABELS, counts: metrics.buckets, unit: 'sessions' },
      breakHistogram: { title: 'Break Length Distribution', labels: BREAK_BUCKET_LABELS, counts: breakBuckets, unit: 'breaks' },
      hourHeatmap: needHeatmap
        ? buildHourHeatmap(rangeDays, sortedWork, ctx)
        : { days: [], hours: [], cells: [], maxMinutes: 15 },
      estimateAccuracy,
      monthCalendar: { month: monthKey, cells: calCells, maxMinutes: calMaxMin },
      focusTrend: needFocusTrend
        ? buildFocusTrend(rangeDays, sortedWork, config, diffMs, query.tab === 'year', sortedWorkDayKeys)
        : { labels: [], deepWorkPct: [], avgSessionMin: [], switchesPerHr: [] },
      topTasks,
      fatigueCurve: needFatigue
        ? buildFatigueCurve(sortedWork, breaksInRange, deepThresholdSec, diffMs)
        : { hours: [], avgSessionMinByHour: [], sessionCountByHour: [], avgBreakAfterDeepMin: null, avgBreakAfterShallowMin: null },
      focusRatio: needFocusRatio
        ? buildFocusRatio(sortedWork, totalBreakSec, sessionsInRange, deepThresholdSec)
        : { deepWorkMin: 0, shallowWorkMin: 0, breakMin: 0, idleMin: 0 },
      workdayDrift: needDrift
        ? buildWorkdayDrift(rangeDays, sortedWork, spMeta, diffMs, config.workdayDriftLines, todayStr, workByDay)
        : { labels: [], startMin: [], endMin: [], spanMin: [], startRefMin: null, endRefMin: null, startRefLabel: '', endRefLabel: '' },
      yearOverview: needYearOverview
        ? buildYearOverview(query.anchorDay.slice(0, 4), store, sessionWorkByDay, ctx, curPeriod.workSecByDay, rangeDays)
        : { year: query.anchorDay.slice(0, 4), months: [], monthTotalsMin: [], calendarCells: [], maxDayMin: 60 },
      weeklyTrend: needWeeklyTrend
        ? buildWeeklyTrend(
            query.anchorDay,
            store.sessions,
            ctx,
            curPeriod.workSecByDay,
            needPrev ? prevPeriod.workSecByDay : undefined,
          )
        : { weeks: [], avgWeeklyMin: 0, weeklyGoalMin: config.dailyGoalMinutes * 5 },
      habits,
      velocity: needVelocity
        ? buildVelocityData(store, rangeDays, diffMs, ctx)
        : { days: rangeDays, completedCounts: [], accuracyPctByDay: [], totalCompleted: 0, avgCycleHours: null },
      tagTrend: needTagTrend
        ? buildTagTrendData(store, sp, rangeDays, sortedWork, diffMs, spIndex.allById, sortedWorkDayKeys)
        : { days: rangeDays, series: [] },
      reschedule: needReschedule
        ? buildRescheduleRecurringData(store, rangeDays, diffMs, ctx)
        : { totalReschedules: 0, doneCount: 0, skippedCount: 0, missedCount: 0, recurringItems: [], rescheduleByDay: { days: rangeDays, counts: [] } },
      goalHistory: needGoalHistory
        ? buildGoalHistoryData(store, rangeDays, curPeriod.workSecByDay, config.dailyGoalMinutes, todayStr)
        : { days: rangeDays, actualMin: [], goalMin: [], hitCount: 0, currentStreak: 0, bestStreak: 0 },
      deviceBreakdown: needDeviceBreakdown
        ? buildDeviceBreakdownData(store, rangeDays, diffMs, ctx)
        : { items: [], totalMin: 0 },
      planAdherence: needPlanAdherence
        ? buildPlanAdherenceData(store, rangeDays, diffMs, ctx)
        : { days: rangeDays, plannedCounts: [], completedPlannedCounts: [], unplannedCompletedCounts: [], adherencePct: null },
    },
    activityLog: isActivityTab ? buildActivityLog(sessionsInRange, breaksInRange, activeMatches, ctx) : [],
  };
}
