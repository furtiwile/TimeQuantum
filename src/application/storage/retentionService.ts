import {
  BREAK_BUCKET_EDGES_SEC,
  DeviceBlob,
  MonthlySummary,
  PluginConfig,
  SESSION_BUCKET_EDGES_SEC,
  SESSION_IDX,
  SESSION_KIND,
  SessionTuple,
} from '../../domain/types';
import { bucketIndex, isValidSessionTuple } from '../../domain/config';
import { formatDayKey, formatMonthKey, subtractMonths } from '../../domain/time';

export function deduplicateSessions(lists: SessionTuple[][]): SessionTuple[] {
  const byKey = new Map<string, SessionTuple>();
  for (const list of lists) {
    for (const tuple of list) {
      if (!isValidSessionTuple(tuple)) continue;
      const key = `${tuple[SESSION_IDX.START_SEC]}:${tuple[SESSION_IDX.TASK_ID]}:${tuple[SESSION_IDX.KIND]}`;
      const existing = byKey.get(key);
      if (!existing || tuple[SESSION_IDX.DURATION_SEC] > existing[SESSION_IDX.DURATION_SEC]) {
        byKey.set(key, tuple);
      }
    }
  }
  return Array.from(byKey.values()).sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);
}

function emptyMonthlySummary(month: string): MonthlySummary {
  return {
    month,
    workSec: 0,
    breakSec: 0,
    breakCount: 0,
    sessionCount: 0,
    deepWorkSec: 0,
    contextSwitches: 0,
    byProject: {},
    sessionBuckets: new Array(SESSION_BUCKET_EDGES_SEC.length + 1).fill(0),
    breakBuckets: new Array(BREAK_BUCKET_EDGES_SEC.length + 1).fill(0),
    hourTotalsSec: new Array(24).fill(0),
  };
}

export function cloneSummary(s: MonthlySummary): MonthlySummary {
  return {
    month: s.month,
    workSec: s.workSec || 0,
    breakSec: s.breakSec || 0,
    breakCount: s.breakCount || 0,
    sessionCount: s.sessionCount || 0,
    deepWorkSec: s.deepWorkSec || 0,
    contextSwitches: s.contextSwitches || 0,
    byProject: { ...(s.byProject || {}) },
    sessionBuckets: Array.isArray(s.sessionBuckets)
      ? [...s.sessionBuckets]
      : new Array(SESSION_BUCKET_EDGES_SEC.length + 1).fill(0),
    breakBuckets: Array.isArray(s.breakBuckets)
      ? [...s.breakBuckets]
      : new Array(BREAK_BUCKET_EDGES_SEC.length + 1).fill(0),
    hourTotalsSec:
      Array.isArray(s.hourTotalsSec) && s.hourTotalsSec.length === 24
        ? [...s.hourTotalsSec]
        : new Array(24).fill(0),
  };
}

export function mergeMonthlySummaries(
  target: Record<string, MonthlySummary>,
  incoming: Record<string, MonthlySummary>,
): Record<string, MonthlySummary> {
  const out: Record<string, MonthlySummary> = {};
  for (const [m, s] of Object.entries(target)) out[m] = cloneSummary(s);

  for (const [m, s] of Object.entries(incoming)) {
    if (!out[m]) {
      out[m] = cloneSummary(s);
      continue;
    }
    const cur = out[m];
    cur.workSec += s.workSec || 0;
    cur.breakSec += s.breakSec || 0;
    cur.breakCount += s.breakCount || 0;
    cur.sessionCount += s.sessionCount || 0;
    cur.deepWorkSec += s.deepWorkSec || 0;
    cur.contextSwitches += s.contextSwitches || 0;
    for (const [pid, sec] of Object.entries(s.byProject || {})) {
      cur.byProject[pid] = (cur.byProject[pid] || 0) + sec;
    }
    for (let i = 0; i < cur.sessionBuckets.length; i++) {
      cur.sessionBuckets[i] += s.sessionBuckets?.[i] || 0;
    }
    for (let i = 0; i < cur.breakBuckets.length; i++) {
      cur.breakBuckets[i] += s.breakBuckets?.[i] || 0;
    }
    for (let i = 0; i < 24; i++) {
      cur.hourTotalsSec[i] += s.hourTotalsSec?.[i] || 0;
    }
  }
  return out;
}

/** Folds sessions older than `retentionMonths` into monthly summaries and prunes unused titles. */
export function applyRetentionRollup(
  blob: DeviceBlob,
  config: PluginConfig,
  nowMs: number,
  startOfNextDayDiffMs = 0,
): number {
  const cutoffMonth = subtractMonths(formatMonthKey(nowMs, startOfNextDayDiffMs), config.retentionMonths);
  const kept: SessionTuple[] = [];
  const toRollup: SessionTuple[] = [];

  for (const s of blob.sessions) {
    if (formatMonthKey(s[SESSION_IDX.START_SEC] * 1000, startOfNextDayDiffMs) < cutoffMonth) {
      toRollup.push(s);
    } else {
      kept.push(s);
    }
  }
  if (toRollup.length === 0) return 0;

  const deepSec = config.deepWorkThresholdMinutes * 60;
  const maxGapSec = config.maxBreakGapMinutes * 60;
  const sorted = [...toRollup].sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);

  const explicitBreaks = sorted
    .filter((s) => s[SESSION_IDX.KIND] === SESSION_KIND.BREAK)
    .map((s) => ({ startSec: s[SESSION_IDX.START_SEC], endSec: s[SESSION_IDX.START_SEC] + s[SESSION_IDX.DURATION_SEC] }));
  let ebIdx = 0;
  let prevWork: SessionTuple | null = null;
  let prevWorkDay = '';

  for (const s of sorted) {
    const [startSec, durSec, taskId, projId, kind] = s;
    const dayKey = formatDayKey(startSec * 1000, startOfNextDayDiffMs);
    const month = dayKey.slice(0, 7);
    if (!blob.summaries[month]) blob.summaries[month] = emptyMonthlySummary(month);
    const sum = blob.summaries[month];

    if (kind === SESSION_KIND.WORK) {
      sum.workSec += durSec;
      sum.sessionCount += 1;
      if (durSec >= deepSec) sum.deepWorkSec += durSec;
      const pKey = projId || '__none__';
      sum.byProject[pKey] = (sum.byProject[pKey] || 0) + durSec;
      sum.sessionBuckets[bucketIndex(durSec, SESSION_BUCKET_EDGES_SEC)] += 1;
      sum.hourTotalsSec[new Date(startSec * 1000).getHours()] += durSec;

      if (prevWork && prevWorkDay === dayKey) {
        if (prevWork[SESSION_IDX.TASK_ID] !== taskId) sum.contextSwitches += 1;
        const prevEnd = prevWork[SESSION_IDX.START_SEC] + prevWork[SESSION_IDX.DURATION_SEC];
        const gap = startSec - prevEnd;
        if (gap > 0 && gap <= maxGapSec) {
          while (ebIdx < explicitBreaks.length && explicitBreaks[ebIdx].endSec <= prevEnd) {
            ebIdx += 1;
          }
          const overlaps = ebIdx < explicitBreaks.length && explicitBreaks[ebIdx].startSec < startSec;
          if (!overlaps) {
            sum.breakSec += gap;
            sum.breakCount += 1;
            sum.breakBuckets[bucketIndex(gap, BREAK_BUCKET_EDGES_SEC)] += 1;
          }
        }
      }
      prevWork = s;
      prevWorkDay = dayKey;
    } else if (kind === SESSION_KIND.BREAK) {
      sum.breakSec += durSec;
      sum.breakCount += 1;
      sum.breakBuckets[bucketIndex(durSec, BREAK_BUCKET_EDGES_SEC)] += 1;
    }
  }

  blob.sessions = kept;
  pruneTitleCaches(blob);
  blob.updatedAt = nowMs;
  return toRollup.length;
}

export function collectUsedTaskIds(blob: DeviceBlob): Set<string> {
  const usedTasks = new Set<string>();
  for (const s of blob.sessions) {
    if (s[SESSION_IDX.TASK_ID]) usedTasks.add(s[SESSION_IDX.TASK_ID]);
  }
  if (blob.activeSession) {
    usedTasks.add(blob.activeSession.taskId);
  }
  for (const tid of Array.from(usedTasks)) {
    const parentId = blob.taskParents?.[tid];
    if (parentId) usedTasks.add(parentId);
  }
  return usedTasks;
}

export function pruneTitleCaches(blob: DeviceBlob): void {
  const usedTasks = collectUsedTaskIds(blob);
  const usedProjects = new Set<string>();
  for (const s of blob.sessions) {
    if (s[SESSION_IDX.PROJECT_ID]) usedProjects.add(s[SESSION_IDX.PROJECT_ID]);
  }
  for (const sum of Object.values(blob.summaries)) {
    for (const pid of Object.keys(sum.byProject || {})) {
      if (pid !== '__none__') usedProjects.add(pid);
    }
  }
  if (blob.activeSession?.projectId) {
    usedProjects.add(blob.activeSession.projectId);
  }
  for (const tid of Object.keys(blob.taskTitles)) {
    if (!usedTasks.has(tid)) delete blob.taskTitles[tid];
  }
  if (blob.taskParents) {
    for (const tid of Object.keys(blob.taskParents)) {
      if (!usedTasks.has(tid)) delete blob.taskParents[tid];
    }
  }
  if (blob.taskTags) {
    for (const tid of Object.keys(blob.taskTags)) {
      if (!usedTasks.has(tid)) delete blob.taskTags[tid];
    }
  }
  for (const pid of Object.keys(blob.projectTitles)) {
    if (!usedProjects.has(pid)) delete blob.projectTitles[pid];
  }
}
