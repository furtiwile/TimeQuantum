import { SESSION_IDX, SESSION_KIND, SessionTuple, WorkdayDriftLineMode } from '../../domain/types';
import type {
  ActivityLogEntry,
  DerivedBreak,
  WorkdayDriftData,
  WorkdaySpanData,
} from '../../domain/interfaces';
import { colorForKey, sessionKey } from '../../domain/config';
import { formatDayKey, formatShortDate, minuteOfDay } from '../../domain/time';
import {
  LookupContext,
  SpDailyMeta,
  average,
  classifyTaskWorkStatus,
  resolveDaySpan,
  resolveProjectId,
  stdDev,
} from './shared';

const EVENING_SPILLOVER_MINUTE = 19 * 60;

export function resolveProjectName(projectId: string, ctx: LookupContext): string {
  if (!projectId) return '';
  return ctx.projectById.get(projectId)?.title || ctx.store.projectTitles[projectId] || 'Deleted Project';
}

export function resolveParentTitle(taskId: string, ctx: LookupContext): string | undefined {
  const parentId = ctx.allById.get(taskId)?.parentId || ctx.store.taskParents?.[taskId];
  if (!parentId) return undefined;
  return ctx.allById.get(parentId)?.title || ctx.store.taskTitles[parentId] || undefined;
}

export function taskHasNotes(taskId: string, ctx: LookupContext): boolean {
  const live = ctx.allById.get(taskId)?.notes;
  if (typeof live === 'string' && live.length > 0) return true;
  const saved = ctx.store.taskNotes?.[taskId];
  return typeof saved === 'string' && saved.length > 0;
}

export function buildWorkdaySpan(
  rangeDays: string[],
  workSecByDay: Map<string, number>,
  sortedWork: SessionTuple[],
  spMeta: SpDailyMeta,
  ctx: LookupContext,
  todayStr?: string,
  workByDay?: Map<string, SessionTuple[]>,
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
    const span = resolveDaySpan(d, sortedWork, spMeta, diffMs, workByDay);
    if (!span) continue;

    startMins.push(span.sMin);
    endMins.push(span.eMin);
    spanMins.push(span.eMin - span.sMin);
    for (const s of span.daySessions) {
      const sEnd = minuteOfDay((s[SESSION_IDX.START_SEC] + s[SESSION_IDX.DURATION_SEC]) * 1000, d);
      if (sEnd > EVENING_SPILLOVER_MINUTE) {
        const sStart = minuteOfDay(s[SESSION_IDX.START_SEC] * 1000, d);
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
  workByDay?: Map<string, SessionTuple[]>,
): WorkdayDriftData {
  const labels: string[] = [];
  const startMin: number[] = [];
  const endMin: number[] = [];
  const spanMin: number[] = [];
  const refStartMin: number[] = [];
  const refEndMin: number[] = [];
  const offsetMin = Math.round(diffMs / 60000);
  const isSingleDay = rangeDays.length <= 1;

  const startIdx = Math.max(0, rangeDays.length - 31);
  for (let i = startIdx; i < rangeDays.length; i++) {
    const d = rangeDays[i];
    const span = resolveDaySpan(d, sortedWork, spMeta, diffMs, workByDay);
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
      const effProj = resolveProjectId(taskId, projId, ctx);
      const proj = ctx.projectById.get(effProj);
      const projectName = effProj ? resolveProjectName(effProj, ctx) : '—';
      const projectColor = effProj ? colorForKey(effProj, proj?.theme?.primary) : '#94a3b8';
      entries.push({
        dayKey: formatDayKey(startSec * 1000, diffMs),
        startSec,
        endSec: startSec + durSec,
        durationSec: durSec,
        taskId,
        projectId: effProj,
        sessionKey: sKey,
        title,
        parentTitle: resolveParentTitle(taskId, ctx),
        hasNotes: taskHasNotes(taskId, ctx),
        isNonWork: classifyTaskWorkStatus(taskId, effProj, ctx) === 'non_working',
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
      sessionKey: b.sessionKey ?? (b.explicit ? `${b.startSec}:${b.durationSec}::${SESSION_KIND.BREAK}` : ''),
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
    const effProj = resolveProjectId(active.taskId, active.projectId, ctx);
    const proj = ctx.projectById.get(effProj);
    const todayStr = formatDayKey(ctx.query.nowMs, diffMs);
    entries.push({
      dayKey: todayStr,
      startSec,
      endSec,
      durationSec: Math.max(0, endSec - startSec),
      taskId: active.taskId,
      projectId: effProj,
      sessionKey: '',
      title: active.taskTitle || ctx.allById.get(active.taskId)?.title || 'Active task',
      parentTitle: resolveParentTitle(active.taskId, ctx),
      hasNotes: taskHasNotes(active.taskId, ctx),
      isNonWork: classifyTaskWorkStatus(active.taskId, effProj, ctx) === 'non_working',
      projectName: proj?.title || ctx.store.projectTitles[effProj] || (effProj ? 'Project' : '—'),
      projectColor: effProj ? colorForKey(effProj, proj?.theme?.primary) : '#10b981',
      kind: 'live',
    });
  }

  return entries.sort((a, b) => b.startSec - a.startSec);
}
