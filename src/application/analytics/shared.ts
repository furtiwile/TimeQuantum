import {
  MergedStoreData,
  PluginConfig,
  SESSION_BUCKET_EDGES_SEC,
  SESSION_IDX,
  SESSION_KIND,
  SessionTuple,
  WorkClassification,
} from '../../domain/types';
import type {
  AnalyticsQuery,
  DerivedBreak,
  ProjectLike,
  SpDataInput,
  TagLike,
  TaskLike,
} from '../../domain/interfaces';
import { bucketIndex, sessionKey } from '../../domain/config';
import { formatDayKey, minuteOfDay } from '../../domain/time';
import {
  classifyTaskWorkStatus,
  matchesFilters,
  resolveGroupBuckets,
  resolveProjectId,
  resolveTaskGroup,
  resolveTaskTagIds,
} from './filtering';

export {
  classifyTaskWorkStatus,
  matchesFilters,
  resolveGroupBuckets,
  resolveProjectId,
  resolveTaskGroup,
  resolveTaskTagIds,
};

export const SESSION_BUCKET_LABELS = ['<5m', '5–15m', '15–25m', '25–45m', '45–60m', '60–90m', '90m+'];
export const BREAK_BUCKET_LABELS = ['<2m', '2–5m', '5–15m', '15–30m', '30–60m', '60m+'];

export interface GroupBucket {
  id: string;
  label: string;
  color: string;
  weight: number;
}

export interface LookupContext {
  store: MergedStoreData;
  sp: SpDataInput;
  config: PluginConfig;
  query: AnalyticsQuery;
  allById: Map<string, TaskLike>;
  leafTasks: TaskLike[];
  matchingLeafTasks?: TaskLike[];
  projectById: Map<string, ProjectLike>;
  tagById: Map<string, TagLike>;
  workingTagSet: Set<string>;
  nonWorkingTagSet: Set<string>;
  workingProjectSet: Set<string>;
  nonWorkingProjectSet: Set<string>;
  filterCache?: Map<string, boolean>;
  statusCache?: Map<string, WorkClassification>;
  bucketCache?: Map<string, GroupBucket[]>;
}

export interface SpDailyMeta {
  breakSecByDay: Record<string, number>;
  breakNrByDay: Record<string, number>;
  workStartByDay: Record<string, number>;
  workEndByDay: Record<string, number>;
}

export function average(values: number[]): number | null {
  return values.length > 0 ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
}

export function stdDev(values: number[]): number {
  const mean = average(values);
  if (mean === null || values.length < 2) return 0;
  return Math.sqrt(values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length);
}

/** Returns leaf tasks only so parent tasks aggregating subtask durations are not double-counted. */
export function getLeafTasks(tasks: TaskLike[], archivedTasks: TaskLike[]): {
  allById: Map<string, TaskLike>;
  leafTasks: TaskLike[];
} {
  const allById = new Map<string, TaskLike>();
  for (const t of archivedTasks) allById.set(t.id, t);
  for (const t of tasks) allById.set(t.id, t);
  const leafTasks = Array.from(allById.values()).filter((t) => !t.subTaskIds?.length);
  return { allById, leafTasks };
}

/** Fast path for deriving hybrid breaks from pre-sorted work sessions and pre-extracted explicit breaks. */
export function deriveHybridBreaksFromSorted(
  sortedWork: SessionTuple[],
  sortedWorkDayKeys: string[],
  explicitBreaks: DerivedBreak[],
  maxBreakGapMinutes: number,
  startOfNextDayDiffMs: number,
): DerivedBreak[] {
  const maxGapSec = maxBreakGapMinutes * 60;
  let explicitNeedsSort = false;
  for (let i = 1; i < explicitBreaks.length; i++) {
    if (explicitBreaks[i].startSec < explicitBreaks[i - 1].startSec) {
      explicitNeedsSort = true;
      break;
    }
  }
  const explicit = explicitNeedsSort
    ? explicitBreaks.slice().sort((a, b) => a.startSec - b.startSec)
    : explicitBreaks.slice();
  const derived: DerivedBreak[] = explicit.slice();
  if (sortedWork.length <= 1) return derived;

  let ebIdx = 0;
  let addedImplicit = false;
  let maxEndSec = sortedWork[0][SESSION_IDX.START_SEC] + sortedWork[0][SESSION_IDX.DURATION_SEC];

  for (let i = 1; i < sortedWork.length; i++) {
    const curr = sortedWork[i];
    const currStart = curr[SESSION_IDX.START_SEC];
    const currEnd = currStart + curr[SESSION_IDX.DURATION_SEC];
    const currDay = sortedWorkDayKeys[i];
    const gap = currStart - maxEndSec;
    if (gap > 0 && gap <= maxGapSec) {
      const prevEndDay = formatDayKey(maxEndSec * 1000, startOfNextDayDiffMs);
      if (prevEndDay === currDay) {
        while (ebIdx < explicit.length && explicit[ebIdx].startSec + explicit[ebIdx].durationSec <= maxEndSec) {
          ebIdx += 1;
        }
        const overlaps = ebIdx < explicit.length && explicit[ebIdx].startSec < currStart;
        if (!overlaps) {
          derived.push({ startSec: maxEndSec, durationSec: gap, dayKey: currDay, explicit: false });
          addedImplicit = true;
        }
      }
    }
    if (currEnd > maxEndSec) maxEndSec = currEnd;
  }

  return addedImplicit ? derived.sort((a, b) => a.startSec - b.startSec) : derived;
}

/** Combines explicit breaks with non-overlapping implicit gaps up to `maxBreakGapMinutes`. */
export function deriveHybridBreaks(
  sessions: SessionTuple[],
  maxBreakGapMinutes: number,
  startOfNextDayDiffMs: number,
): DerivedBreak[] {
  const explicit: DerivedBreak[] = [];
  const work: SessionTuple[] = [];

  for (const s of sessions) {
    if (s[SESSION_IDX.KIND] === SESSION_KIND.BREAK) {
      explicit.push({
        startSec: s[SESSION_IDX.START_SEC],
        durationSec: s[SESSION_IDX.DURATION_SEC],
        dayKey: formatDayKey(s[SESSION_IDX.START_SEC] * 1000, startOfNextDayDiffMs),
        explicit: true,
        sessionKey: sessionKey(s),
      });
    } else if (s[SESSION_IDX.KIND] === SESSION_KIND.WORK) {
      work.push(s);
    }
  }

  work.sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);
  const workDayKeys = new Array<string>(work.length);
  for (let i = 0; i < work.length; i++) {
    workDayKeys[i] = formatDayKey(work[i][SESSION_IDX.START_SEC] * 1000, startOfNextDayDiffMs);
  }
  return deriveHybridBreaksFromSorted(work, workDayKeys, explicit, maxBreakGapMinutes, startOfNextDayDiffMs);
}

/** Sums explicit and non-overlapping implicit break seconds without allocating `DerivedBreak` objects. */
export function sumHybridBreakSec(
  sessions: SessionTuple[],
  maxBreakGapMinutes: number,
  startOfNextDayDiffMs: number,
): number {
  const maxGapSec = maxBreakGapMinutes * 60;
  const explicit: Array<{ startSec: number; endSec: number }> = [];
  const work: SessionTuple[] = [];
  let totalSec = 0;

  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    const kind = s[SESSION_IDX.KIND];
    if (kind === SESSION_KIND.BREAK) {
      const startSec = s[SESSION_IDX.START_SEC];
      const durSec = s[SESSION_IDX.DURATION_SEC];
      totalSec += durSec;
      explicit.push({ startSec, endSec: startSec + durSec });
    } else if (kind === SESSION_KIND.WORK) {
      work.push(s);
    }
  }

  if (work.length <= 1) return totalSec;
  explicit.sort((a, b) => a.startSec - b.startSec);
  work.sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);
  let ebIdx = 0;
  let maxEndSec = work[0][SESSION_IDX.START_SEC] + work[0][SESSION_IDX.DURATION_SEC];

  for (let i = 1; i < work.length; i++) {
    const curr = work[i];
    const currStart = curr[SESSION_IDX.START_SEC];
    const currEnd = currStart + curr[SESSION_IDX.DURATION_SEC];
    const gap = currStart - maxEndSec;
    if (gap > 0 && gap <= maxGapSec) {
      const prevEndDay = formatDayKey(maxEndSec * 1000, startOfNextDayDiffMs);
      const currDay = formatDayKey(currStart * 1000, startOfNextDayDiffMs);
      if (prevEndDay === currDay) {
        while (ebIdx < explicit.length && explicit[ebIdx].endSec <= maxEndSec) {
          ebIdx += 1;
        }
        if (!(ebIdx < explicit.length && explicit[ebIdx].startSec < currStart)) {
          totalSec += gap;
        }
      }
    }
    if (currEnd > maxEndSec) maxEndSec = currEnd;
  }

  return totalSec;
}

export function collectSpDailyMeta(sp: SpDataInput, daysSet: Set<string>, ctx?: LookupContext): SpDailyMeta {
  const breakSecByDay: Record<string, number> = {};
  const breakNrByDay: Record<string, number> = {};
  const workStartByDay: Record<string, number> = {};
  const workEndByDay: Record<string, number> = {};

  if (ctx) {
    const workMode = ctx.query.selectedWorkMode || 'all';
    if (workMode !== 'all' || ctx.query.selectedTagId !== 'all') {
      return { breakSecByDay, breakNrByDay, workStartByDay, workEndByDay };
    }
  }

  const merge = (
    src: Record<string, number> | undefined,
    dst: Record<string, number>,
    mode: 'sum' | 'min' | 'max',
  ) => {
    if (!src) return;
    for (const [d, v] of Object.entries(src)) {
      if (!daysSet.has(d) || typeof v !== 'number' || !Number.isFinite(v)) continue;
      if (dst[d] === undefined) dst[d] = v;
      else if (mode === 'sum') dst[d] += v;
      else if (mode === 'min') dst[d] = Math.min(dst[d], v);
      else dst[d] = Math.max(dst[d], v);
    }
  };

  const selectedProject = ctx?.query.selectedProjectId ?? 'all';
  if (selectedProject === 'all') {
    merge(sp.workContextBreakTime, breakSecByDay, 'sum');
    merge(sp.workContextBreakNr, breakNrByDay, 'sum');
    merge(sp.workContextWorkStart, workStartByDay, 'min');
    merge(sp.workContextWorkEnd, workEndByDay, 'max');
  }

  for (const p of sp.projects) {
    if (selectedProject !== 'all' && p.id !== selectedProject) continue;
    merge(p.breakTime, breakSecByDay, 'sum');
    merge(p.breakNr, breakNrByDay, 'sum');
    merge(p.workStart, workStartByDay, 'min');
    merge(p.workEnd, workEndByDay, 'max');
  }

  return { breakSecByDay, breakNrByDay, workStartByDay, workEndByDay };
}

function buildPeriodWorkMap(
  days: string[],
  spSecByDay: Map<string, number>,
  sessionWorkByDay: Map<string, number>,
): { workSecByDay: Map<string, number>; dailyOnlyDays: string[] } {
  const workSecByDay = new Map<string, number>();
  const dailyOnlyDays: string[] = [];

  for (const day of days) {
    const sessSec = sessionWorkByDay.get(day) || 0;
    const spSec = spSecByDay.get(day) || 0;
    if (sessSec > 0) {
      workSecByDay.set(day, Math.max(sessSec, spSec));
    } else if (spSec > 0) {
      workSecByDay.set(day, spSec);
      dailyOnlyDays.push(day);
    } else {
      workSecByDay.set(day, 0);
    }
  }

  return { workSecByDay, dailyOnlyDays };
}

function collectSpSecByDay(daysSet: Set<string>, ctx: LookupContext): Map<string, number> {
  const spSecByDay = new Map<string, number>();
  if (daysSet.size === 0) return spSecByDay;
  let minDay = '\uffff';
  let maxDay = '';
  for (const d of daysSet) {
    if (d < minDay) minDay = d;
    if (d > maxDay) maxDay = d;
  }
  const tasks = ctx.matchingLeafTasks ?? ctx.leafTasks;
  const needFilter = !ctx.matchingLeafTasks;
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    const byDay = t.timeSpentOnDay;
    if (!byDay) continue;
    if (needFilter && !matchesFilters(t.id, t.projectId || '', ctx)) continue;
    for (const d in byDay) {
      if (d < minDay || d > maxDay) continue;
      const ms = byDay[d];
      if (!ms || ms <= 0 || !daysSet.has(d)) continue;
      spSecByDay.set(d, (spSecByDay.get(d) || 0) + Math.round(ms / 1000));
    }
  }
  return spSecByDay;
}

export function sumPeriodWorkSec(
  days: string[],
  sessionWorkByDay: Map<string, number>,
  ctx: LookupContext,
): { workSecByDay: Map<string, number>; dailyOnlyDays: string[] } {
  const spSecByDay = collectSpSecByDay(new Set(days), ctx);
  return buildPeriodWorkMap(days, spSecByDay, sessionWorkByDay);
}

/** Scans leaf tasks once across both current and previous period ranges. */
export function sumBothPeriodsWorkSec(
  currentDays: string[],
  previousDays: string[],
  sessionWorkByDay: Map<string, number>,
  ctx: LookupContext,
  allDaysSet?: Set<string>,
): {
  current: { workSecByDay: Map<string, number>; dailyOnlyDays: string[] };
  previous: { workSecByDay: Map<string, number>; dailyOnlyDays: string[] };
} {
  const daysSet = allDaysSet ?? new Set([...currentDays, ...previousDays]);
  const spSecByDay = collectSpSecByDay(daysSet, ctx);
  return {
    current: buildPeriodWorkMap(currentDays, spSecByDay, sessionWorkByDay),
    previous: buildPeriodWorkMap(previousDays, spSecByDay, sessionWorkByDay),
  };
}

export function computeActiveAverage(
  days: string[],
  workSecByDay: Map<string, number>,
  config: PluginConfig,
  todayStr?: string,
) {
  const minSec = config.minActiveDayMinutes * 60;
  let totalSec = 0;
  let activeDays = 0;
  let elapsedDays = 0;
  for (const d of days) {
    const sec = workSecByDay.get(d) || 0;
    totalSec += sec;
    if (sec >= minSec) activeDays += 1;
    if (!todayStr || d <= todayStr) elapsedDays += 1;
  }
  const denom = config.onlyActiveDaysInAverages ? activeDays : elapsedDays;
  return { activeDays, avgDailyMin: denom > 0 ? Math.round(totalSec / 60 / denom) : 0 };
}

export function computeSessionMetrics(
  sortedWork: SessionTuple[],
  config: PluginConfig,
  diffMs: number,
  precomputedDayKeys?: string[],
  singleDay = false,
) {
  const buckets = new Array(SESSION_BUCKET_EDGES_SEC.length + 1).fill(0);
  const deepThresholdSec = config.deepWorkThresholdMinutes * 60;

  let totalSec = 0;
  let deepWorkSec = 0;
  let longestSessionSec = 0;
  let taskSwitches = 0;
  let projectSwitches = 0;
  let prev: SessionTuple | null = null;
  let prevDay = '';

  for (let i = 0; i < sortedWork.length; i++) {
    const s = sortedWork[i];
    const dur = s[SESSION_IDX.DURATION_SEC];
    totalSec += dur;
    buckets[bucketIndex(dur, SESSION_BUCKET_EDGES_SEC)] += 1;
    if (dur >= deepThresholdSec) deepWorkSec += dur;
    if (dur > longestSessionSec) longestSessionSec = dur;

    if (singleDay) {
      if (prev) {
        if (prev[SESSION_IDX.TASK_ID] !== s[SESSION_IDX.TASK_ID]) taskSwitches += 1;
        if (prev[SESSION_IDX.PROJECT_ID] !== s[SESSION_IDX.PROJECT_ID]) projectSwitches += 1;
      }
    } else {
      const d = precomputedDayKeys ? precomputedDayKeys[i] : formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs);
      if (prev && prevDay === d) {
        if (prev[SESSION_IDX.TASK_ID] !== s[SESSION_IDX.TASK_ID]) taskSwitches += 1;
        if (prev[SESSION_IDX.PROJECT_ID] !== s[SESSION_IDX.PROJECT_ID]) projectSwitches += 1;
      }
      prevDay = d;
    }
    prev = s;
  }

  return {
    buckets,
    deepWorkSec,
    longestSessionSec,
    taskSwitches,
    projectSwitches,
    totalSec,
    avgSessionSec: sortedWork.length > 0 ? Math.round(totalSec / sortedWork.length) : 0,
    deepWorkPct: totalSec > 0 ? Math.round((deepWorkSec / totalSec) * 100) : 0,
    switchesPerHour: totalSec > 0 ? Number(((taskSwitches / totalSec) * 3600).toFixed(1)) : 0,
  };
}

export function groupWorkByDay(
  sortedWork: SessionTuple[],
  diffMs: number,
): Map<string, SessionTuple[]> {
  const byDay = new Map<string, SessionTuple[]>();
  for (const s of sortedWork) {
    const d = formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs);
    let list = byDay.get(d);
    if (!list) {
      list = [];
      byDay.set(d, list);
    }
    list.push(s);
  }
  return byDay;
}

export function resolveDaySpan(
  dayKey: string,
  sortedWork: SessionTuple[],
  spMeta: SpDailyMeta,
  diffMs: number,
  workByDay?: Map<string, SessionTuple[]>,
): { sMin: number; eMin: number; daySessions: SessionTuple[] } | null {
  const daySessions = workByDay
    ? workByDay.get(dayKey) || []
    : sortedWork.filter((s) => formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs) === dayKey);
  if (daySessions.length > 0) {
    let minStartSec = daySessions[0][SESSION_IDX.START_SEC];
    let maxEndSec = minStartSec + daySessions[0][SESSION_IDX.DURATION_SEC];
    for (let i = 1; i < daySessions.length; i++) {
      const sStart = daySessions[i][SESSION_IDX.START_SEC];
      const sEnd = sStart + daySessions[i][SESSION_IDX.DURATION_SEC];
      if (sStart < minStartSec) minStartSec = sStart;
      if (sEnd > maxEndSec) maxEndSec = sEnd;
    }
    const sMin = minuteOfDay(minStartSec * 1000, dayKey);
    const rawEMin = minuteOfDay(maxEndSec * 1000, dayKey);
    const eMin = maxEndSec > minStartSec && rawEMin < sMin ? sMin + (maxEndSec - minStartSec) / 60 : rawEMin;
    return eMin >= sMin ? { sMin, eMin, daySessions } : null;
  }
  if (spMeta.workStartByDay[dayKey] && spMeta.workEndByDay[dayKey]) {
    const sMin = minuteOfDay(spMeta.workStartByDay[dayKey], dayKey);
    const eMin = minuteOfDay(spMeta.workEndByDay[dayKey], dayKey);
    return eMin >= sMin ? { sMin, eMin, daySessions } : null;
  }
  return null;
}
