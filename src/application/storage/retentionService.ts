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
import { formatDayKey, formatMonthKey, getLocalHourInfo, subtractMonths } from '../../domain/time';

function isDuplicateSession(a: SessionTuple, b: SessionTuple): boolean {
  return (
    a[SESSION_IDX.START_SEC] === b[SESSION_IDX.START_SEC] &&
    a[SESSION_IDX.TASK_ID] === b[SESSION_IDX.TASK_ID] &&
    a[SESSION_IDX.KIND] === b[SESSION_IDX.KIND]
  );
}

export function deduplicateSessions(lists: SessionTuple[][]): SessionTuple[] {
  // Fast zero-Map, zero-sort path for a single already-sorted, valid, deduplicated list
  if (lists.length === 1) {
    const single = lists[0];
    const len = single.length;
    let ok = true;
    let prevSec = -Infinity;
    for (let i = 0; i < len; i++) {
      const t = single[i];
      if (!isValidSessionTuple(t)) {
        ok = false;
        break;
      }
      const sec = t[SESSION_IDX.START_SEC];
      if (sec < prevSec) {
        ok = false;
        break;
      }
      if (sec === prevSec) {
        for (let j = i - 1; j >= 0 && single[j][SESSION_IDX.START_SEC] === sec; j--) {
          if (isDuplicateSession(single[j], t)) {
            ok = false;
            break;
          }
        }
        if (!ok) break;
      }
      prevSec = sec;
    }
    if (ok) return single.slice();
  }

  const flat: SessionTuple[] = [];
  let sorted = true;
  let prevSec = -Infinity;
  for (let l = 0; l < lists.length; l++) {
    const list = lists[l];
    for (let i = 0; i < list.length; i++) {
      const tuple = list[i];
      if (!isValidSessionTuple(tuple)) continue;
      const sec = tuple[SESSION_IDX.START_SEC];
      if (sec < prevSec) sorted = false;
      prevSec = sec;
      flat.push(tuple);
    }
  }
  if (flat.length <= 1) return flat;
  if (!sorted) flat.sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);

  let write = 0;
  let runStart = 0;
  let runSec = flat[0][SESSION_IDX.START_SEC];
  for (let read = 0; read < flat.length; read++) {
    const cur = flat[read];
    const sec = cur[SESSION_IDX.START_SEC];
    if (sec !== runSec) {
      runStart = write;
      runSec = sec;
    }
    let dupIdx = -1;
    for (let j = runStart; j < write; j++) {
      if (flat[j][SESSION_IDX.TASK_ID] === cur[SESSION_IDX.TASK_ID] && flat[j][SESSION_IDX.KIND] === cur[SESSION_IDX.KIND]) {
        dupIdx = j;
        break;
      }
    }
    if (dupIdx >= 0) {
      if (cur[SESSION_IDX.DURATION_SEC] > flat[dupIdx][SESSION_IDX.DURATION_SEC]) {
        flat[dupIdx] = cur;
      }
    } else {
      flat[write++] = cur;
    }
  }
  flat.length = write;
  return flat;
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

export function mergeMonthlySummaryMaps(
  maps: ReadonlyArray<Record<string, MonthlySummary> | undefined>,
): Record<string, MonthlySummary> {
  const out: Record<string, MonthlySummary> = {};
  for (let mIdx = 0; mIdx < maps.length; mIdx++) {
    const incoming = maps[mIdx];
    if (!incoming) continue;
    for (const m in incoming) {
      const s = incoming[m];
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
  }
  return out;
}

export function mergeMonthlySummaries(
  target: Record<string, MonthlySummary>,
  incoming: Record<string, MonthlySummary>,
): Record<string, MonthlySummary> {
  return mergeMonthlySummaryMaps([target, incoming]);
}

/** Conservative epoch-second upper bound for `YYYY-MM` so newer timestamps skip `formatMonthKey`. */
export function monthCutoffUpperBoundSec(monthKey: string, startOfNextDayDiffMs: number): number {
  const [y, m] = monthKey.split('-').map(Number);
  return Math.floor((new Date(y, m, 1).getTime() + startOfNextDayDiffMs) / 1000) + 172_800;
}

function addDurationSplitByHour(
  hourTotalsSec: number[],
  startSec: number,
  durSec: number,
  startOfNextDayDiffMs: number,
): void {
  let cursorMs = startSec * 1000;
  let remainingMs = durSec * 1000;
  while (remainingMs > 0) {
    const info = getLocalHourInfo(cursorMs, startOfNextDayDiffMs);
    const sliceEndMs = Math.min(cursorMs + remainingMs, info.hourEndMs);
    const sliceMs = sliceEndMs - cursorMs;
    if (sliceMs <= 0) break;
    hourTotalsSec[info.hour] += sliceMs / 1000;
    cursorMs = sliceEndMs;
    remainingMs -= sliceMs;
  }
}

/** Deterministically computes monthly summaries for a set of sessions (splitting multi-hour sessions across hours). */
export function computeMonthlySummaryForSessions(
  sessions: SessionTuple[],
  config: PluginConfig,
  startOfNextDayDiffMs = 0,
): Record<string, MonthlySummary> {
  const out: Record<string, MonthlySummary> = {};
  if (sessions.length === 0) return out;

  const deepSec = config.deepWorkThresholdMinutes * 60;
  const maxGapSec = config.maxBreakGapMinutes * 60;
  const sorted = [...sessions].sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);

  const explicitBreaks: Array<{ startSec: number; endSec: number }> = [];
  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    if (s[SESSION_IDX.KIND] === SESSION_KIND.BREAK) {
      explicitBreaks.push({
        startSec: s[SESSION_IDX.START_SEC],
        endSec: s[SESSION_IDX.START_SEC] + s[SESSION_IDX.DURATION_SEC],
      });
    }
  }
  let ebIdx = 0;
  let prevWork: SessionTuple | null = null;
  let prevWorkDay = '';

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const [startSec, durSec, taskId, projId, kind] = s;
    const dayKey = formatDayKey(startSec * 1000, startOfNextDayDiffMs);
    const month = dayKey.slice(0, 7);
    let sum = out[month];
    if (!sum) {
      sum = emptyMonthlySummary(month);
      out[month] = sum;
    }

    if (kind === SESSION_KIND.WORK) {
      sum.workSec += durSec;
      sum.sessionCount += 1;
      if (durSec >= deepSec) sum.deepWorkSec += durSec;
      const pKey = projId || '__none__';
      sum.byProject[pKey] = (sum.byProject[pKey] || 0) + durSec;
      sum.sessionBuckets[bucketIndex(durSec, SESSION_BUCKET_EDGES_SEC)] += 1;
      addDurationSplitByHour(sum.hourTotalsSec, startSec, durSec, startOfNextDayDiffMs);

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
  const cutoffUpperSec = monthCutoffUpperBoundSec(cutoffMonth, startOfNextDayDiffMs);
  const kept: SessionTuple[] = [];
  const toRollup: SessionTuple[] = [];

  for (let i = 0; i < blob.sessions.length; i++) {
    const s = blob.sessions[i];
    const startSec = s[SESSION_IDX.START_SEC];
    if (startSec < cutoffUpperSec && formatMonthKey(startSec * 1000, startOfNextDayDiffMs) < cutoffMonth) {
      toRollup.push(s);
    } else {
      kept.push(s);
    }
  }
  if (toRollup.length === 0) return 0;

  const computed = computeMonthlySummaryForSessions(toRollup, config, startOfNextDayDiffMs);
  blob.summaries = mergeMonthlySummaries(blob.summaries, computed);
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
  if (blob.taskRepeatCfgIds) {
    for (const tid of Object.keys(blob.taskRepeatCfgIds)) {
      if (!usedTasks.has(tid)) delete blob.taskRepeatCfgIds[tid];
    }
  }
  if (blob.tagTitles) {
    const usedTags = new Set<string>();
    if (blob.taskTags) {
      for (const tags of Object.values(blob.taskTags)) {
        for (const tagId of tags) usedTags.add(tagId);
      }
    }
    for (const tagId of Object.keys(blob.tagTitles)) {
      if (!usedTags.has(tagId)) delete blob.tagTitles[tagId];
    }
  }
  if (blob.recurringTitles) {
    const usedRec = new Set<string>();
    if (blob.recurringEvents) {
      for (const e of blob.recurringEvents) if (e[1]) usedRec.add(e[1]);
    }
    if (blob.pendingRecurring) {
      for (const p of Object.values(blob.pendingRecurring)) if (p.repeatCfgId) usedRec.add(p.repeatCfgId);
    }
    if (blob.taskRepeatCfgIds) {
      for (const rid of Object.values(blob.taskRepeatCfgIds)) if (rid) usedRec.add(rid);
    }
    for (const rid of Object.keys(blob.recurringTitles)) {
      if (!usedRec.has(rid)) delete blob.recurringTitles[rid];
    }
  }
  for (const pid of Object.keys(blob.projectTitles)) {
    if (!usedProjects.has(pid)) delete blob.projectTitles[pid];
  }
}
