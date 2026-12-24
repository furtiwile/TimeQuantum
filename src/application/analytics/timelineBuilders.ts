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
import { formatDayKey, getRangeDays, minuteOfDay } from '../../domain/time';
import {
  LookupContext,
  matchesFilters,
  resolveGroupBuckets,
  resolveTaskGroup,
} from './shared';
import { resolveParentTitle, taskHasNotes } from './workdayBuilders';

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
