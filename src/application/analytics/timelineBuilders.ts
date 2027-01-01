import { SESSION_IDX, SESSION_KIND, SessionTuple } from '../../domain/types';
import type {
  DailyBarSeries,
  DailyBarsData,
  DerivedBreak,
  GanttData,
  GanttSegment,
  HourHeatmapData,
} from '../../domain/interfaces';
import { colorForKey, sessionKey } from '../../domain/config';
import { formatDayKey, getLocalHourInfo, minuteOfDay } from '../../domain/time';
import { rangeTimeBoundsSec, sliceSessionsByTimeRange } from './indexing';
import {
  LookupContext,
  classifyTaskWorkStatus,
  matchesFilters,
  resolveGroupBuckets,
  resolveProjectId,
} from './shared';
import { resolveParentTitle, resolveProjectName, taskHasNotes } from './workdayBuilders';

export function buildGanttData(
  rangeDays: string[],
  filteredSessions: SessionTuple[],
  breaksInRange: DerivedBreak[],
  activeMatches: boolean,
  ctx: LookupContext,
): GanttData {
  const diffMs = ctx.query.startOfNextDayDiffMs;
  const todayStr = formatDayKey(ctx.query.nowMs, diffMs);
  const isClampedToWeek = (ctx.query.tab === 'month' || ctx.query.tab === 'year') && rangeDays.length > 7;
  let rows = rangeDays;
  if (isClampedToWeek) {
    const todayIdx = rangeDays.indexOf(todayStr);
    if (todayIdx >= 0) {
      const endIdx = Math.max(6, todayIdx);
      rows = rangeDays.slice(endIdx - 6, endIdx + 1);
    } else {
      let lastSessDayIdx = -1;
      const rangeDayIdx = new Map(rangeDays.map((d, i) => [d, i]));
      for (let i = filteredSessions.length - 1; i >= 0; i--) {
        const d = formatDayKey(filteredSessions[i][SESSION_IDX.START_SEC] * 1000, diffMs);
        const idx = rangeDayIdx.get(d);
        if (idx !== undefined && idx > lastSessDayIdx) {
          lastSessDayIdx = idx;
          if (lastSessDayIdx === rangeDays.length - 1) break;
        }
      }
      if (lastSessDayIdx >= 0) {
        const endIdx = Math.max(6, lastSessDayIdx);
        rows = rangeDays.slice(endIdx - 6, endIdx + 1);
      } else {
        rows = rangeDays.slice(0, 7);
      }
    }
  }
  const rowByDay = new Map(rows.map((d, i) => [d, i]));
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
    rawDurationSec: number,
    segSessionKey: string,
    kind: GanttSegment['kind'],
    label: string,
    projectId: string,
    projectName: string | undefined,
    color: string,
    taskId: string,
    parentTitle?: string,
    hasNotes?: boolean,
    isNonWork?: boolean,
  ) => {
    const rawStartMin = minuteOfDay(startMs, dayKey);
    const rawEndMin = minuteOfDay(endMs, dayKey);
    const adjustedEndMin =
      endMs > startMs && rawEndMin <= rawStartMin
        ? rawStartMin + (endMs - startMs) / 60_000
        : rawEndMin;
    const startMin = Math.max(dayMinBound, Math.min(dayMaxBound, rawStartMin));
    const endMin = Math.max(dayMinBound, Math.min(dayMaxBound, adjustedEndMin));
    if (endMin <= startMin) return;
    minMinute = Math.min(minMinute, startMin);
    maxMinute = Math.max(maxMinute, endMin);
    segments.push({
      dayKey,
      rowIndex,
      startMin,
      endMin,
      durationSec: Math.round((endMin - startMin) * 60),
      startSec: Math.floor(startMs / 1000),
      endSec: Math.floor(endMs / 1000),
      rawDurationSec,
      sessionKey: segSessionKey,
      kind,
      label,
      parentTitle,
      hasNotes,
      isNonWork,
      projectId,
      projectName,
      color,
      taskId,
    });
  };

  for (const tuple of ganttSessions) {
    const [startSec, durSec, taskId, projId, kind] = tuple;
    const dKey = formatDayKey(startSec * 1000, diffMs);
    const rowIdx = rowByDay.get(dKey);
    if (rowIdx === undefined) continue;
    const sKey = sessionKey(tuple);

    if (kind === SESSION_KIND.WORK) {
      const title = ctx.allById.get(taskId)?.title || ctx.store.taskTitles[taskId] || '(Deleted task)';
      const effProj = resolveProjectId(taskId, projId, ctx);
      const projName = effProj ? resolveProjectName(effProj, ctx) : undefined;
      const isNonWork = classifyTaskWorkStatus(taskId, effProj, ctx) === 'non_working';
      const primaryBucket = resolveGroupBuckets(taskId, effProj, ctx)[0];
      const color = primaryBucket ? primaryBucket.color : colorForKey(effProj || '__none__');
      pushClamped(
        dKey,
        rowIdx,
        startSec * 1000,
        (startSec + durSec) * 1000,
        durSec,
        sKey,
        'work',
        title,
        effProj,
        projName,
        color,
        taskId,
        resolveParentTitle(taskId, ctx),
        taskHasNotes(taskId, ctx),
        isNonWork,
      );
    } else if (kind === SESSION_KIND.IDLE_DISCARDED) {
      const rawTaskTitle = ctx.allById.get(taskId)?.title || ctx.store.taskTitles[taskId] || '';
      const effProj = resolveProjectId(taskId, projId, ctx);
      const projName = effProj ? resolveProjectName(effProj, ctx) : undefined;
      pushClamped(
        dKey,
        rowIdx,
        startSec * 1000,
        (startSec + durSec) * 1000,
        durSec,
        sKey,
        'idle',
        rawTaskTitle || 'Idle (discarded)',
        effProj,
        projName,
        '#9ca3af',
        taskId,
      );
    }
  }

  for (const b of breaksInRange) {
    if (!b.explicit && b.durationSec < 60) continue;
    const rowIdx = rowByDay.get(b.dayKey);
    if (rowIdx === undefined) continue;
    const bKey = b.sessionKey ?? (b.explicit ? `${b.startSec}:${b.durationSec}::${SESSION_KIND.BREAK}` : '');
    pushClamped(
      b.dayKey,
      rowIdx,
      b.startSec * 1000,
      (b.startSec + b.durationSec) * 1000,
      b.durationSec,
      bKey,
      'break',
      b.explicit ? 'Break' : 'Pause / Break',
      '',
      undefined,
      '#94a3b8',
      '',
    );
  }

  const active = ctx.store.activeSession;
  if (active && activeMatches) {
    const startDayKey = formatDayKey(active.startMs, diffMs);
    const endMs = Math.max(active.startMs + 1000, ctx.query.nowMs);
    const rawDurSec = Math.max(0, Math.round((ctx.query.nowMs - active.startMs) / 1000));
    const title = active.taskTitle || ctx.allById.get(active.taskId)?.title || 'Active task';
    const effProj = resolveProjectId(active.taskId, active.projectId, ctx);
    const projName = effProj ? resolveProjectName(effProj, ctx) : undefined;
    const isNonWork = classifyTaskWorkStatus(active.taskId, effProj, ctx) === 'non_working';
    const primaryBucket = resolveGroupBuckets(active.taskId, effProj, ctx)[0];
    const color = primaryBucket ? primaryBucket.color : colorForKey(effProj || '__none__');
    const parentTitle = resolveParentTitle(active.taskId, ctx);
    const hasNotes = taskHasNotes(active.taskId, ctx);

    if (startDayKey !== todayStr) {
      const startRowIdx = rowByDay.get(startDayKey);
      if (startRowIdx !== undefined) {
        pushClamped(
          startDayKey,
          startRowIdx,
          active.startMs,
          endMs,
          rawDurSec,
          '',
          'live',
          title,
          effProj,
          projName,
          color,
          active.taskId,
          parentTitle,
          hasNotes,
          isNonWork,
        );
      }
    }

    const todayRowIdx = rowByDay.get(todayStr);
    if (todayRowIdx !== undefined) {
      pushClamped(
        todayStr,
        todayRowIdx,
        active.startMs,
        endMs,
        rawDurSec,
        '',
        'live',
        title,
        effProj,
        projName,
        color,
        active.taskId,
        parentTitle,
        hasNotes,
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
  for (let i = 0; i < dailyOnlyDays.length; i++) {
    const d = dailyOnlyDays[i];
    const idx = dayIdxMap.get(d);
    if (idx !== undefined) dailyOnlyIdx.set(d, idx);
  }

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
      const info = getLocalHourInfo(cursorMs, diffMs);
      const sliceEnd = Math.min(endMs, info.hourEndMs);
      const sliceMin = (sliceEnd - cursorMs) / 60_000;
      if (sliceMin > 0) {
        const rowIdx = isGroupedByDow
          ? (info.dow + 6) % 7
          : dayIdxMap!.get(info.dayKey);
        if (rowIdx !== undefined) {
          const idx = rowIdx * 24 + info.hour;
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
