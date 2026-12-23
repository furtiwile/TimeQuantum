import { SESSION_IDX, SESSION_KIND, SessionTuple, WorkdayDriftLineMode } from '../../domain/types';
import type {
  ActivityLogEntry,
  DailyBarSeries,
  DailyBarsData,
  DerivedBreak,
  GanttData,
  GanttSegment,
  HourHeatmapData,
  WorkdayDriftData,
  WorkdaySpanData,
} from '../../domain/interfaces';
import { colorForKey, sessionKey } from '../../domain/config';
import { formatDayKey, formatShortDate, getRangeDays, minuteOfDay } from '../../domain/time';
import {
  LookupContext,
  SpDailyMeta,
  average,
  matchesFilters,
  resolveDaySpan,
  resolveGroupBuckets,
  resolveTaskGroup,
  stdDev,
} from './shared';

const EVENING_SPILLOVER_MINUTE = 19 * 60;

function resolveParentTitle(taskId: string, ctx: LookupContext): string | undefined {
  const parentId = ctx.allById.get(taskId)?.parentId || ctx.store.taskParents?.[taskId];
  if (!parentId) return undefined;
  return ctx.allById.get(parentId)?.title || ctx.store.taskTitles[parentId] || undefined;
}

function taskHasNotes(taskId: string, ctx: LookupContext): boolean {
  const live = ctx.allById.get(taskId)?.notes;
  if (typeof live === 'string' && live.length > 0) return true;
  const saved = ctx.store.taskNotes?.[taskId];
  return typeof saved === 'string' && saved.length > 0;
}

export function buildGanttData(
  rangeDays: string[],
  filteredSessions: SessionTuple[],
  breaksInRange: DerivedBreak[],
  activeMatches: boolean,
  ctx: LookupContext,
): GanttData {
  const rows =
    ctx.query.tab === 'month' || ctx.query.tab === 'year'
      ? getRangeDays('week', ctx.query.anchorDay).current
      : rangeDays;
  const rowByDay = new Map(rows.map((d, i) => [d, i]));
  const diffMs = ctx.query.startOfNextDayDiffMs;
  const offsetMin = Math.round(diffMs / 60000);
  const dayMinBound = offsetMin;
  const dayMaxBound = 1440 + offsetMin;
  const segments: GanttSegment[] = [];
  let minMinute = dayMaxBound;
  let maxMinute = dayMinBound;

  const pushClamped = (
    dayKey: string,
    rowIndex: number,
    startMs: number,
    endMs: number,
    kind: GanttSegment['kind'],
    label: string,
    projectId: string,
    color: string,
    taskId: string,
    parentTitle?: string,
    hasNotes?: boolean,
  ) => {
    const startMin = Math.max(dayMinBound, Math.min(dayMaxBound, minuteOfDay(startMs, dayKey)));
    const endMin = Math.max(dayMinBound, Math.min(dayMaxBound, minuteOfDay(endMs, dayKey)));
    if (endMin <= startMin) return;
    minMinute = Math.min(minMinute, startMin);
    maxMinute = Math.max(maxMinute, endMin);
    segments.push({
      dayKey,
      rowIndex,
      startMin,
      endMin,
      durationSec: Math.round((endMin - startMin) * 60),
      kind,
      label,
      parentTitle,
      hasNotes,
      projectId,
      color,
      taskId,
    });
  };

  for (const [startSec, durSec, taskId, projId, kind] of filteredSessions) {
    const dKey = formatDayKey(startSec * 1000, diffMs);
    const rowIdx = rowByDay.get(dKey);
    if (rowIdx === undefined) continue;

    if (kind === SESSION_KIND.WORK) {
      const title = ctx.allById.get(taskId)?.title || ctx.store.taskTitles[taskId] || '(Deleted task)';
      const color =
        ctx.query.groupBy === 'task'
          ? colorForKey(resolveTaskGroup(taskId, ctx).id)
          : colorForKey(projId || '__none__', ctx.projectById.get(projId)?.theme?.primary);
      pushClamped(
        dKey,
        rowIdx,
        startSec * 1000,
        (startSec + durSec) * 1000,
        'work',
        title,
        projId,
        color,
        taskId,
        resolveParentTitle(taskId, ctx),
        taskHasNotes(taskId, ctx),
      );
    } else if (kind === SESSION_KIND.IDLE_DISCARDED) {
      pushClamped(dKey, rowIdx, startSec * 1000, (startSec + durSec) * 1000, 'idle', 'Idle (discarded)', projId, '#9ca3af', taskId);
    }
  }

  for (const b of breaksInRange) {
    const rowIdx = rowByDay.get(b.dayKey);
    if (rowIdx === undefined) continue;
    pushClamped(b.dayKey, rowIdx, b.startSec * 1000, (b.startSec + b.durationSec) * 1000, 'break', b.explicit ? 'Break' : 'Pause / Break', '', '#94a3b8', '');
  }

  const active = ctx.store.activeSession;
  if (active && activeMatches) {
    const rowIdx = rowByDay.get(ctx.query.anchorDay);
    if (rowIdx !== undefined) {
      const title = `${active.taskTitle || ctx.allById.get(active.taskId)?.title || 'Active task'} (live)`;
      const color = colorForKey(active.projectId || '__none__', ctx.projectById.get(active.projectId)?.theme?.primary);
      pushClamped(
        ctx.query.anchorDay,
        rowIdx,
        active.startMs,
        ctx.query.nowMs,
        'live',
        title,
        active.projectId,
        color,
        active.taskId,
        resolveParentTitle(active.taskId, ctx),
        taskHasNotes(active.taskId, ctx),
      );
    }
  }

  if (segments.length === 0) {
    minMinute = 8 * 60;
    maxMinute = 18 * 60;
  } else {
    const step = Math.max(1, ctx.config.ganttRoundMinutes);
    const padThreshold = Math.max(0, ctx.config.ganttPaddingMinutes);
    const padAmount = Math.max(0, ctx.config.ganttPaddingAmountMinutes);
    let floored = Math.floor(minMinute / step) * step;
    if (padThreshold > 0 && padAmount > 0 && minMinute - floored < padThreshold) {
      floored -= padAmount;
    }
    let ceiled = Math.ceil(maxMinute / step) * step;
    if (padThreshold > 0 && padAmount > 0 && ceiled - maxMinute < padThreshold) {
      ceiled += padAmount;
    }
    minMinute = Math.max(dayMinBound, floored);
    maxMinute = Math.min(dayMaxBound, Math.max(minMinute + Math.max(step, 15), ceiled));
  }

  return { rows, segments, minMinute, maxMinute, isLive: activeMatches };
}

export function buildDailyBars(
  rangeDays: string[],
  dailyOnlyDays: string[],
  sortedWork: SessionTuple[],
  sessionWorkByDay: Map<string, number>,
  ctx: LookupContext,
): DailyBarsData {
  const seriesMap = new Map<string, DailyBarSeries>();

  const addMinutes = (dayIdx: number, taskId: string, projectId: string, minutes: number) => {
    for (const b of resolveGroupBuckets(taskId, projectId, ctx)) {
      let s = seriesMap.get(b.id);
      if (!s) {
        s = { id: b.id, name: b.label, color: b.color, valuesMin: new Array(rangeDays.length).fill(0) };
        seriesMap.set(b.id, s);
      }
      s.valuesMin[dayIdx] += minutes * b.weight;
    }
  };

  rangeDays.forEach((day, dayIdx) => {
    if ((sessionWorkByDay.get(day) || 0) > 0) {
      for (const s of sortedWork) {
        if (formatDayKey(s[SESSION_IDX.START_SEC] * 1000, ctx.query.startOfNextDayDiffMs) !== day) continue;
        addMinutes(dayIdx, s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], s[SESSION_IDX.DURATION_SEC] / 60);
      }
      return;
    }
    for (const t of ctx.leafTasks) {
      const ms = t.timeSpentOnDay?.[day];
      if (!ms || ms <= 0 || !matchesFilters(t.id, t.projectId || '', ctx)) continue;
      addMinutes(dayIdx, t.id, t.projectId || '', ms / 60000);
    }
  });

  const series = Array.from(seriesMap.values()).map((s) => ({
    ...s,
    valuesMin: s.valuesMin.map((v) => Math.round(v)),
  }));

  return { days: rangeDays, series, goalMinutes: ctx.config.dailyGoalMinutes, dailyOnlyDays };
}

export function buildHourHeatmap(rangeDays: string[], sortedWork: SessionTuple[], ctx: LookupContext): HourHeatmapData {
  const isGroupedByDow = ctx.query.tab === 'month' || ctx.query.tab === 'year';
  const days = isGroupedByDow ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] : rangeDays;
  const buckets = new Map<string, number>();
  let maxMinutes = 0;

  for (const s of sortedWork) {
    const dt = new Date(s[SESSION_IDX.START_SEC] * 1000);
    const hour = dt.getHours();
    const rowKey = isGroupedByDow
      ? String((dt.getDay() + 6) % 7)
      : formatDayKey(s[SESSION_IDX.START_SEC] * 1000, ctx.query.startOfNextDayDiffMs);
    const k = `${rowKey}|${hour}`;
    const next = (buckets.get(k) || 0) + s[SESSION_IDX.DURATION_SEC] / 60;
    buckets.set(k, next);
    if (next > maxMinutes) maxMinutes = next;
  }

  const cells: Array<[number, number, number]> = [];
  days.forEach((day, rowIdx) => {
    const rowKey = isGroupedByDow ? String(rowIdx) : day;
    for (let hour = 0; hour < 24; hour++) {
      const val = Math.round(buckets.get(`${rowKey}|${hour}`) || 0);
      if (val > 0) cells.push([hour, rowIdx, val]);
    }
  });

  return {
    days,
    hours: Array.from({ length: 24 }, (_, i) => i),
    cells,
    maxMinutes: Math.max(15, Math.round(maxMinutes)),
  };
}

export function buildWorkdaySpan(
  rangeDays: string[],
  workSecByDay: Map<string, number>,
  sortedWork: SessionTuple[],
  spMeta: SpDailyMeta,
  ctx: LookupContext,
  todayStr?: string,
): WorkdaySpanData {
  const startMins: number[] = [];
  const endMins: number[] = [];
  const spanMins: number[] = [];
  let eveningSpilloverSec = 0;
  const minActiveSec = ctx.config.minActiveDayMinutes * 60;
  const diffMs = ctx.query.startOfNextDayDiffMs;
  const excludeToday = rangeDays.length > 1 && Boolean(todayStr);

  for (const d of rangeDays) {
    if (excludeToday && d === todayStr) continue;
    if (ctx.config.onlyActiveDaysInAverages && (workSecByDay.get(d) || 0) < minActiveSec) continue;
    const span = resolveDaySpan(d, sortedWork, spMeta, diffMs);
    if (!span) continue;

    startMins.push(span.sMin);
    endMins.push(span.eMin);
    spanMins.push(span.eMin - span.sMin);
    for (const s of span.daySessions) {
      const sStart = minuteOfDay(s[SESSION_IDX.START_SEC] * 1000, d);
      const sEnd = minuteOfDay((s[SESSION_IDX.START_SEC] + s[SESSION_IDX.DURATION_SEC]) * 1000, d);
      if (sEnd > EVENING_SPILLOVER_MINUTE) {
        eveningSpilloverSec += Math.round((sEnd - Math.max(sStart, EVENING_SPILLOVER_MINUTE)) * 60);
      }
    }
  }

  const startStd = startMins.length >= 2 ? stdDev(startMins) : null;
  return {
    avgStartMin: average(startMins),
    avgEndMin: average(endMins),
    avgSpanMin: average(spanMins),
    startStdDevMin: startStd !== null ? Math.round(startStd) : null,
    consistencyScore: startStd !== null ? Math.max(0, Math.min(100, Math.round(100 - startStd / 1.8))) : null,
    eveningSpilloverSec,
    daysSampled: startMins.length,
  };
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function computeDriftRefs(
  startMin: number[],
  endMin: number[],
  mode: WorkdayDriftLineMode,
): { startRefMin: number | null; endRefMin: number | null; startRefLabel: string; endRefLabel: string } {
  if (mode === 'none' || startMin.length === 0 || endMin.length === 0) {
    return { startRefMin: null, endRefMin: null, startRefLabel: '', endRefLabel: '' };
  }
  if (mode === 'median') {
    const s = percentile(startMin, 0.5);
    const e = percentile(endMin, 0.5);
    return {
      startRefMin: s !== null ? Math.round(s) : null,
      endRefMin: e !== null ? Math.round(e) : null,
      startRefLabel: 'Median start',
      endRefLabel: 'Median end',
    };
  }
  if (mode === 'earliest_latest') {
    return {
      startRefMin: Math.min(...startMin),
      endRefMin: Math.max(...endMin),
      startRefLabel: 'Earliest start',
      endRefLabel: 'Latest end',
    };
  }
  if (mode === 'p25_p75') {
    const s = percentile(startMin, 0.25);
    const e = percentile(endMin, 0.75);
    return {
      startRefMin: s !== null ? Math.round(s) : null,
      endRefMin: e !== null ? Math.round(e) : null,
      startRefLabel: 'P25 start',
      endRefLabel: 'P75 end',
    };
  }
  const s = average(startMin);
  const e = average(endMin);
  return {
    startRefMin: s !== null ? Math.round(s) : null,
    endRefMin: e !== null ? Math.round(e) : null,
    startRefLabel: 'Avg start',
    endRefLabel: 'Avg end',
  };
}

export function buildWorkdayDrift(
  rangeDays: string[],
  sortedWork: SessionTuple[],
  spMeta: SpDailyMeta,
  diffMs: number,
  lineMode: WorkdayDriftLineMode = 'avg',
  todayStr?: string,
): WorkdayDriftData {
  const labels: string[] = [];
  const startMin: number[] = [];
  const endMin: number[] = [];
  const spanMin: number[] = [];
  const refStartMin: number[] = [];
  const refEndMin: number[] = [];
  const offsetMin = Math.round(diffMs / 60000);
  const isSingleDay = rangeDays.length <= 1;

  for (const d of rangeDays.length > 31 ? rangeDays.slice(-31) : rangeDays) {
    const span = resolveDaySpan(d, sortedWork, spMeta, diffMs);
    if (!span) continue;
    const clampedStart = Math.max(offsetMin, Math.min(1440 + offsetMin, Math.round(span.sMin)));
    const clampedEnd = Math.max(clampedStart, Math.min(1440 + offsetMin, Math.round(span.eMin)));
    labels.push(formatShortDate(d));
    startMin.push(clampedStart);
    endMin.push(clampedEnd);
    spanMin.push(clampedEnd - clampedStart);
    if (!todayStr || d !== todayStr) {
      refStartMin.push(clampedStart);
      refEndMin.push(clampedEnd);
    }
  }

  const refs = isSingleDay
    ? { startRefMin: null, endRefMin: null, startRefLabel: '', endRefLabel: '' }
    : computeDriftRefs(refStartMin, refEndMin, lineMode);
  return { labels, startMin, endMin, spanMin, ...refs };
}

export function buildActivityLog(
  sessionsInRange: SessionTuple[],
  breaksInRange: DerivedBreak[],
  activeMatches: boolean,
  ctx: LookupContext,
): ActivityLogEntry[] {
  const diffMs = ctx.query.startOfNextDayDiffMs;
  const entries: ActivityLogEntry[] = [];

  for (const tuple of sessionsInRange) {
    const [startSec, durSec, taskId, projId, kind] = tuple;
    const sKey = sessionKey(tuple);
    if (kind === SESSION_KIND.WORK) {
      const title = ctx.allById.get(taskId)?.title || ctx.store.taskTitles[taskId] || '(Deleted task)';
      const proj = ctx.projectById.get(projId);
      const projectName = proj?.title || ctx.store.projectTitles[projId] || (projId ? 'Deleted Project' : '—');
      const projectColor = projId ? colorForKey(projId, proj?.theme?.primary) : '#94a3b8';
      entries.push({
        dayKey: formatDayKey(startSec * 1000, diffMs),
        startSec,
        endSec: startSec + durSec,
        durationSec: durSec,
        taskId,
        projectId: projId,
        sessionKey: sKey,
        title,
        parentTitle: resolveParentTitle(taskId, ctx),
        hasNotes: taskHasNotes(taskId, ctx),
        projectName,
        projectColor,
        kind: 'work',
      });
    } else if (kind === SESSION_KIND.IDLE_DISCARDED) {
      const title = ctx.allById.get(taskId)?.title || ctx.store.taskTitles[taskId] || 'Idle';
      entries.push({
        dayKey: formatDayKey(startSec * 1000, diffMs),
        startSec,
        endSec: startSec + durSec,
        durationSec: durSec,
        taskId,
        projectId: projId,
        sessionKey: sKey,
        title: `${title} (idle discarded)`,
        hasNotes: false,
        projectName: '—',
        projectColor: '#9ca3af',
        kind: 'idle',
      });
    }
  }

  for (const b of breaksInRange) {
    if (!b.explicit && b.durationSec < 60) continue;
    entries.push({
      dayKey: b.dayKey,
      startSec: b.startSec,
      endSec: b.startSec + b.durationSec,
      durationSec: b.durationSec,
      taskId: '',
      projectId: '',
      sessionKey: b.explicit ? `${b.startSec}:${b.durationSec}::${SESSION_KIND.BREAK}` : '',
      title: b.explicit ? 'Break' : 'Pause / Break',
      hasNotes: false,
      projectName: '—',
      projectColor: '#94a3b8',
      kind: 'break',
    });
  }

  const active = ctx.store.activeSession;
  if (active && activeMatches) {
    const startSec = Math.floor(active.startMs / 1000);
    const endSec = Math.floor(ctx.query.nowMs / 1000);
    const proj = ctx.projectById.get(active.projectId);
    entries.push({
      dayKey: ctx.query.anchorDay,
      startSec,
      endSec,
      durationSec: Math.max(0, endSec - startSec),
      taskId: active.taskId,
      projectId: active.projectId,
      sessionKey: '',
      title: active.taskTitle || ctx.allById.get(active.taskId)?.title || 'Active task',
      parentTitle: resolveParentTitle(active.taskId, ctx),
      hasNotes: taskHasNotes(active.taskId, ctx),
      projectName: proj?.title || ctx.store.projectTitles[active.projectId] || (active.projectId ? 'Project' : '—'),
      projectColor: active.projectId ? colorForKey(active.projectId, proj?.theme?.primary) : '#10b981',
      kind: 'live',
    });
  }

  return entries.sort((a, b) => b.startSec - a.startSec);
}
