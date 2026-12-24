import {
  MergedStoreData,
  PluginConfig,
  SESSION_BUCKET_EDGES_SEC,
  SESSION_IDX,
  SESSION_KIND,
  SessionTuple,
} from '../../domain/types';
import type {
  AnalyticsQuery,
  DerivedBreak,
  ProjectLike,
  SpDataInput,
  TagLike,
  TaskLike,
} from '../../domain/interfaces';
import { bucketIndex, colorForKey } from '../../domain/config';
import { formatDayKey, minuteOfDay } from '../../domain/time';

export const SESSION_BUCKET_LABELS = ['<5m', '5–15m', '15–25m', '25–45m', '45–60m', '60–90m', '90m+'];
export const BREAK_BUCKET_LABELS = ['<2m', '2–5m', '5–15m', '15–30m', '30–60m', '60m+'];

export interface LookupContext {
  store: MergedStoreData;
  sp: SpDataInput;
  config: PluginConfig;
  query: AnalyticsQuery;
  allById: Map<string, TaskLike>;
  leafTasks: TaskLike[];
  projectById: Map<string, ProjectLike>;
  tagById: Map<string, TagLike>;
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

/** Combines explicit breaks with non-overlapping implicit gaps up to `maxBreakGapMinutes`. */
export function deriveHybridBreaks(
  sessions: SessionTuple[],
  maxBreakGapMinutes: number,
  startOfNextDayDiffMs: number,
): DerivedBreak[] {
  const maxGapSec = maxBreakGapMinutes * 60;
  const explicit: DerivedBreak[] = [];
  const work: SessionTuple[] = [];

  for (const s of sessions) {
    if (s[SESSION_IDX.KIND] === SESSION_KIND.BREAK) {
      explicit.push({
        startSec: s[SESSION_IDX.START_SEC],
        durationSec: s[SESSION_IDX.DURATION_SEC],
        dayKey: formatDayKey(s[SESSION_IDX.START_SEC] * 1000, startOfNextDayDiffMs),
        explicit: true,
      });
    } else if (s[SESSION_IDX.KIND] === SESSION_KIND.WORK) {
      work.push(s);
    }
  }

  explicit.sort((a, b) => a.startSec - b.startSec);
  work.sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);
  const derived: DerivedBreak[] = [...explicit];
  let ebIdx = 0;

  for (let i = 1; i < work.length; i++) {
    const prev = work[i - 1];
    const curr = work[i];
    const prevEnd = prev[SESSION_IDX.START_SEC] + prev[SESSION_IDX.DURATION_SEC];
    const currStart = curr[SESSION_IDX.START_SEC];
    const gap = currStart - prevEnd;
    if (gap <= 0 || gap > maxGapSec) continue;

    while (ebIdx < explicit.length && explicit[ebIdx].startSec + explicit[ebIdx].durationSec <= prevEnd) {
      ebIdx += 1;
    }
    const overlaps = ebIdx < explicit.length && explicit[ebIdx].startSec < currStart;
    if (overlaps) continue;

    const prevDay = formatDayKey(prev[SESSION_IDX.START_SEC] * 1000, startOfNextDayDiffMs);
    const currDay = formatDayKey(currStart * 1000, startOfNextDayDiffMs);
    if (prevDay === currDay) {
      derived.push({ startSec: prevEnd, durationSec: gap, dayKey: currDay, explicit: false });
    }
  }

  return derived.sort((a, b) => a.startSec - b.startSec);
}

export function matchesFilters(taskId: string, projectId: string, ctx: LookupContext): boolean {
  if (ctx.query.selectedProjectId !== 'all') {
    const effectiveProject = projectId || ctx.allById.get(taskId)?.projectId || '';
    if (effectiveProject !== ctx.query.selectedProjectId) return false;
  }
  if (ctx.query.selectedTagId !== 'all') {
    if (!ctx.allById.get(taskId)?.tagIds?.includes(ctx.query.selectedTagId)) return false;
  }
  return true;
}

export function collectSpDailyMeta(sp: SpDataInput, daysSet: Set<string>): SpDailyMeta {
  const breakSecByDay: Record<string, number> = {};
  const breakNrByDay: Record<string, number> = {};
  const workStartByDay: Record<string, number> = {};
  const workEndByDay: Record<string, number> = {};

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

  merge(sp.workContextBreakTime, breakSecByDay, 'sum');
  merge(sp.workContextBreakNr, breakNrByDay, 'sum');
  merge(sp.workContextWorkStart, workStartByDay, 'min');
  merge(sp.workContextWorkEnd, workEndByDay, 'max');

  for (const p of sp.projects) {
    merge(p.breakTime, breakSecByDay, 'sum');
    merge(p.breakNr, breakNrByDay, 'sum');
    merge(p.workStart, workStartByDay, 'min');
    merge(p.workEnd, workEndByDay, 'max');
  }

  return { breakSecByDay, breakNrByDay, workStartByDay, workEndByDay };
}

export function sumPeriodWorkSec(
  days: string[],
  sessionWorkByDay: Map<string, number>,
  ctx: LookupContext,
): { workSecByDay: Map<string, number>; dailyOnlyDays: string[] } {
  const daysSet = new Set(days);
  const spSecByDay = new Map<string, number>();

  for (const t of ctx.leafTasks) {
    const byDay = t.timeSpentOnDay;
    if (!byDay || !matchesFilters(t.id, t.projectId || '', ctx)) continue;
    for (const [d, ms] of Object.entries(byDay)) {
      if (!ms || ms <= 0 || !daysSet.has(d)) continue;
      spSecByDay.set(d, (spSecByDay.get(d) || 0) + Math.round(ms / 1000));
    }
  }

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

export function computeActiveAverage(days: string[], workSecByDay: Map<string, number>, config: PluginConfig) {
  const minSec = config.minActiveDayMinutes * 60;
  let totalSec = 0;
  let activeDays = 0;
  for (const d of days) {
    const sec = workSecByDay.get(d) || 0;
    totalSec += sec;
    if (sec >= minSec) activeDays += 1;
  }
  const denom = config.onlyActiveDaysInAverages ? activeDays : days.length;
  return { activeDays, avgDailyMin: denom > 0 ? Math.round(totalSec / 60 / denom) : 0 };
}

export function computeSessionMetrics(sortedWork: SessionTuple[], config: PluginConfig, diffMs: number) {
  const buckets = new Array(SESSION_BUCKET_EDGES_SEC.length + 1).fill(0);
  const deepThresholdSec = config.deepWorkThresholdMinutes * 60;

  let deepWorkSec = 0;
  let longestSessionSec = 0;
  let taskSwitches = 0;
  let projectSwitches = 0;
  let prev: SessionTuple | null = null;
  let prevDay = '';

  for (const s of sortedWork) {
    const dur = s[SESSION_IDX.DURATION_SEC];
    buckets[bucketIndex(dur, SESSION_BUCKET_EDGES_SEC)] += 1;
    if (dur >= deepThresholdSec) deepWorkSec += dur;
    if (dur > longestSessionSec) longestSessionSec = dur;

    const d = formatDayKey(s[SESSION_IDX.START_SEC] * 1000, diffMs);
    if (prev && prevDay === d) {
      if (prev[SESSION_IDX.TASK_ID] !== s[SESSION_IDX.TASK_ID]) taskSwitches += 1;
      if (prev[SESSION_IDX.PROJECT_ID] !== s[SESSION_IDX.PROJECT_ID]) projectSwitches += 1;
    }
    prev = s;
    prevDay = d;
  }

  const totalSec = sortedWork.reduce((acc, s) => acc + s[SESSION_IDX.DURATION_SEC], 0);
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

/** Resolves the grouping ID and display label for a task (merges recurring instances when enabled). */
export function resolveTaskGroup(taskId: string, ctx: LookupContext): { id: string; label: string } {
  const task = ctx.allById.get(taskId);
  const title = task?.title || ctx.store.taskTitles[taskId] || '(Deleted task)';
  if (ctx.config.groupRecurringTasks && task?.repeatCfgId) {
    return {
      id: `repeat:${task.repeatCfgId}`,
      label: ctx.store.recurringTitles[task.repeatCfgId] || title,
    };
  }
  return { id: taskId || title, label: title };
}

/** Resolves display buckets for project, task, or tag grouping. */
export function resolveGroupBuckets(
  taskId: string,
  projectId: string,
  ctx: LookupContext,
): Array<{ id: string; label: string; color: string; weight: number }> {
  if (ctx.query.groupBy === 'project') {
    const pid = projectId || '__none__';
    const proj = ctx.projectById.get(pid);
    const label = proj?.title || ctx.store.projectTitles[pid] || (pid === '__none__' ? 'No Project' : 'Deleted Project');
    return [{ id: pid, label, color: colorForKey(pid, proj?.theme?.primary), weight: 1 }];
  }
  if (ctx.query.groupBy === 'task') {
    const { id, label } = resolveTaskGroup(taskId, ctx);
    return [{ id, label, color: colorForKey(id), weight: 1 }];
  }
  const tagIds = ctx.allById.get(taskId)?.tagIds;
  const keys = tagIds?.length ? tagIds : ['__untagged__'];
  const weight = 1 / keys.length;
  return keys.map((tid) => {
    const tag = ctx.tagById.get(tid);
    const label = tag?.title || (tid === '__untagged__' ? 'Untagged' : 'Deleted Tag');
    return { id: tid, label, color: colorForKey(tid, tag?.color), weight };
  });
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
    const sMin = minuteOfDay(daySessions[0][SESSION_IDX.START_SEC] * 1000, dayKey);
    const last = daySessions[daySessions.length - 1];
    const eMin = minuteOfDay((last[SESSION_IDX.START_SEC] + last[SESSION_IDX.DURATION_SEC]) * 1000, dayKey);
    return eMin >= sMin ? { sMin, eMin, daySessions } : null;
  }
  if (spMeta.workStartByDay[dayKey] && spMeta.workEndByDay[dayKey]) {
    const sMin = minuteOfDay(spMeta.workStartByDay[dayKey], dayKey);
    const eMin = minuteOfDay(spMeta.workEndByDay[dayKey], dayKey);
    return eMin >= sMin ? { sMin, eMin, daySessions } : null;
  }
  return null;
}
