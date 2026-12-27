import { SESSION_IDX, SESSION_KIND, SessionTuple } from '../../domain/types';
import type {
  DailyBarSeries,
  DailyBarsData,
  DerivedBreak,
  GanttData,
  GanttSegment,
  HourHeatmapData,
} from '../../domain/interfaces';
import { colorForKey } from '../../domain/config';
import { formatDayKey, getRangeDays, minuteOfDay, toLogicalDate } from '../../domain/time';
import { rangeTimeBoundsSec, sliceSessionsByTimeRange } from './indexing';
import {
  LookupContext,
  classifyTaskWorkStatus,
  matchesFilters,
  resolveGroupBuckets,
  resolveProjectId,
} from './shared';
import { resolveParentTitle, taskHasNotes } from './workdayBuilders';

export function buildGanttData(
  rangeDays: string[],
  filteredSessions: SessionTuple[],
  breaksInRange: DerivedBreak[],
  activeMatches: boolean,
  ctx: LookupContext,
): GanttData {
  const isClampedToWeek = ctx.query.tab === 'month' || ctx.query.tab === 'year';
  const rows = isClampedToWeek
    ? getRangeDays('week', ctx.query.anchorDay).current
    : rangeDays;
  const rowByDay = new Map(rows.map((d, i) => [d, i]));
  const diffMs = ctx.query.startOfNextDayDiffMs;
  const ganttSessions = isClampedToWeek
    ? (() => {
        const [minSec, maxSec] = rangeTimeBoundsSec(rows, diffMs);
        return sliceSessionsByTimeRange(filteredSessions, minSec, maxSec);
      })()
    : filteredSessions;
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
    isNonWork?: boolean,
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
      isNonWork,
      projectId,
      color,
      taskId,
    });
  };

  for (const [startSec, durSec, taskId, projId, kind] of ganttSessions) {
    const dKey = formatDayKey(startSec * 1000, diffMs);
    const rowIdx = rowByDay.get(dKey);
    if (rowIdx === undefined) continue;

    if (kind === SESSION_KIND.WORK) {
      const title = ctx.allById.get(taskId)?.title || ctx.store.taskTitles[taskId] || '(Deleted task)';
      const effProj = resolveProjectId(taskId, projId, ctx);
      const isNonWork = classifyTaskWorkStatus(taskId, effProj, ctx) === 'non_working';
      const primaryBucket = resolveGroupBuckets(taskId, effProj, ctx)[0];
      const color = primaryBucket ? primaryBucket.color : colorForKey(effProj || '__none__');
      pushClamped(
        dKey,
        rowIdx,
        startSec * 1000,
        (startSec + durSec) * 1000,
        'work',
        title,
        effProj,
        color,
        taskId,
        resolveParentTitle(taskId, ctx),
        taskHasNotes(taskId, ctx),
        isNonWork,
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
    const todayStr = formatDayKey(ctx.query.nowMs, diffMs);
    const rowIdx = rowByDay.get(todayStr);
    if (rowIdx !== undefined) {
      const title = `${active.taskTitle || ctx.allById.get(active.taskId)?.title || 'Active task'} (live)`;
      const effProj = resolveProjectId(active.taskId, active.projectId, ctx);
      const isNonWork = classifyTaskWorkStatus(active.taskId, effProj, ctx) === 'non_working';
      const primaryBucket = resolveGroupBuckets(active.taskId, effProj, ctx)[0];
      const color = primaryBucket ? primaryBucket.color : colorForKey(effProj || '__none__');
      pushClamped(
        todayStr,
        rowIdx,
        active.startMs,
        ctx.query.nowMs,
        'live',
        title,
        effProj,
        color,
        active.taskId,
        resolveParentTitle(active.taskId, ctx),
        taskHasNotes(active.taskId, ctx),
        isNonWork,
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

  return {
    rows,
    segments,
    minMinute,
    maxMinute,
    isLive: activeMatches,
    nonWorkStyle: ctx.query.nonWorkGanttStyle || 'stripes',
  };
}

export function buildDailyBars(
  rangeDays: string[],
  dailyOnlyDays: string[],
  sortedWork: SessionTuple[],
  sessionWorkByDay: Map<string, number>,
  ctx: LookupContext,
  workByDay?: Map<string, SessionTuple[]>,
): DailyBarsData {
  const seriesMap = new Map<string, DailyBarSeries>();
  const dayIdxMap = new Map(rangeDays.map((d, i) => [d, i]));
  const dailyOnlyIdx = new Map<string, number>();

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

  if (workByDay) {
    for (const day of rangeDays) {
      const idx = dayIdxMap.get(day)!;
      if ((sessionWorkByDay.get(day) || 0) > 0) {
        for (const s of workByDay.get(day) || []) {
          addMinutes(idx, s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], s[SESSION_IDX.DURATION_SEC] / 60);
        }
      } else {
        dailyOnlyIdx.set(day, idx);
      }
    }
  } else {
    for (const s of sortedWork) {
      const d = formatDayKey(s[SESSION_IDX.START_SEC] * 1000, ctx.query.startOfNextDayDiffMs);
      const idx = dayIdxMap.get(d);
      if (idx !== undefined && (sessionWorkByDay.get(d) || 0) > 0) {
        addMinutes(idx, s[SESSION_IDX.TASK_ID], s[SESSION_IDX.PROJECT_ID], s[SESSION_IDX.DURATION_SEC] / 60);
      }
    }
    for (const day of rangeDays) {
      if ((sessionWorkByDay.get(day) || 0) <= 0) dailyOnlyIdx.set(day, dayIdxMap.get(day)!);
    }
  }

  if (dailyOnlyIdx.size > 0) {
    const tasks = ctx.matchingLeafTasks ?? ctx.leafTasks;
    const needFilter = !ctx.matchingLeafTasks;
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      const byDay = t.timeSpentOnDay;
      if (!byDay) continue;
      if (needFilter && !matchesFilters(t.id, t.projectId || '', ctx)) continue;
      for (const d in byDay) {
        const idx = dailyOnlyIdx.get(d);
        const ms = byDay[d];
        if (idx === undefined || !ms || ms <= 0) continue;
        addMinutes(idx, t.id, t.projectId || '', ms / 60000);
      }
    }
  }

  const series = Array.from(seriesMap.values()).map((s) => ({
    ...s,
    valuesMin: s.valuesMin.map((v) => Math.round(v)),
  }));

  return { days: rangeDays, series, goalMinutes: ctx.config.dailyGoalMinutes, dailyOnlyDays };
}

export function buildHourHeatmap(rangeDays: string[], sortedWork: SessionTuple[], ctx: LookupContext): HourHeatmapData {
  const isGroupedByDow = ctx.query.tab === 'month' || ctx.query.tab === 'year';
  const days = isGroupedByDow ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] : rangeDays;
  const dayIdxMap = isGroupedByDow ? null : new Map(days.map((d, i) => [d, i]));
  const diffMs = ctx.query.startOfNextDayDiffMs;
  const buckets = new Float64Array(days.length * 24);
  let maxMinutes = 0;

  for (let i = 0; i < sortedWork.length; i++) {
    const s = sortedWork[i];
    let cursorMs = s[SESSION_IDX.START_SEC] * 1000;
    const endMs = cursorMs + s[SESSION_IDX.DURATION_SEC] * 1000;
    while (cursorMs < endMs) {
      const dt = new Date(cursorMs);
      const hour = dt.getHours();
      const msUntilNextHour =
        (59 - dt.getMinutes()) * 60_000 +
        (59 - dt.getSeconds()) * 1_000 +
        (1_000 - dt.getMilliseconds());
      const sliceEnd = Math.min(endMs, cursorMs + msUntilNextHour);
      const sliceMin = (sliceEnd - cursorMs) / 60_000;
      if (sliceMin > 0) {
        const rowIdx = isGroupedByDow
          ? (toLogicalDate(cursorMs, diffMs).getDay() + 6) % 7
          : dayIdxMap!.get(formatDayKey(cursorMs, diffMs));
        if (rowIdx !== undefined) {
          const idx = rowIdx * 24 + hour;
          const next = buckets[idx] + sliceMin;
          buckets[idx] = next;
          if (next > maxMinutes) maxMinutes = next;
        }
      }
      cursorMs = sliceEnd > cursorMs ? sliceEnd : cursorMs + 3_600_000;
    }
  }

  const cells: Array<[number, number, number]> = [];
  for (let rowIdx = 0; rowIdx < days.length; rowIdx++) {
    const base = rowIdx * 24;
    for (let hour = 0; hour < 24; hour++) {
      const val = Math.round(buckets[base + hour]);
      if (val > 0) cells.push([hour, rowIdx, val]);
    }
  }

  return {
    days,
    hours: Array.from({ length: 24 }, (_, i) => i),
    cells,
    maxMinutes: Math.max(15, Math.round(maxMinutes)),
  };
}
