import {
  CompletionTuple,
  DeviceBlob,
  PluginConfig,
  RecurringEventTuple,
  RescheduleTuple,
  SESSION_IDX,
  STORAGE_KEYS,
  YearlyArchiveBlob,
} from '../../domain/types';
import {
  isValidSessionTuple,
  sanitizeCompletionTuples,
  sanitizeNumberMap,
  sanitizeRecurringEventTuples,
  sanitizeRescheduleTuples,
  sanitizeStringArrayMap,
  sanitizeStringMap,
} from '../../domain/config';
import { formatMonthKey, subtractMonths } from '../../domain/time';
import { compressJsonPayload, decompressJsonPayload, mergeTaskNotes } from './compression';
import { deduplicateSessions, monthCutoffUpperBoundSec } from './retentionService';
import {
  mergeCompletionTuples,
  mergeDailyGoalsMap,
  mergePlanSnapshotsMap,
  mergeRecurringEventTuples,
  mergeRescheduleTuples,
  mergeTaskTagsMap,
} from './mergeHelpers';

export function archiveKey(deviceId: string, year: string): string {
  return `${STORAGE_KEYS.ARCHIVE_KEY_PREFIX}${deviceId}:${year}`;
}

export function parseArchiveKey(key: string): { deviceId: string; year: string } | null {
  if (!key.startsWith(STORAGE_KEYS.ARCHIVE_KEY_PREFIX)) return null;
  const rest = key.slice(STORAGE_KEYS.ARCHIVE_KEY_PREFIX.length);
  const sep = rest.lastIndexOf(':');
  if (sep <= 0) return null;
  const deviceId = rest.slice(0, sep);
  const year = rest.slice(sep + 1);
  if (!/^\d{4}$/.test(year)) return null;
  return { deviceId, year };
}

export function createEmptyYearlyArchive(deviceId: string, year: string): YearlyArchiveBlob {
  return {
    schema: 1,
    deviceId,
    year,
    updatedAt: 0,
    sessions: [],
    taskTitles: {},
    projectTitles: {},
    taskParents: {},
    taskTags: {},
    tagTitles: {},
    dailyGoals: {},
    completions: [],
    reschedules: [],
    recurringEvents: [],
    recurringTitles: {},
    planSnapshots: {},
  };
}

export function compressYearlyArchive(archive: YearlyArchiveBlob): string {
  return compressJsonPayload(archive);
}

export function parseYearlyArchive(
  raw: string | null | undefined,
  fallbackDeviceId: string,
  fallbackYear: string,
): YearlyArchiveBlob {
  const empty = createEmptyYearlyArchive(fallbackDeviceId, fallbackYear);
  const parsed = decompressJsonPayload(raw) as Partial<YearlyArchiveBlob> | null;
  if (!parsed || typeof parsed !== 'object') return empty;
  const completions = sanitizeCompletionTuples(parsed.completions);
  const reschedules = sanitizeRescheduleTuples(parsed.reschedules);
  const recurringEvents = sanitizeRecurringEventTuples(parsed.recurringEvents);
  const taskNotes = sanitizeStringMap(parsed.taskNotes);
  const taskRepeatCfgIds = sanitizeStringMap(parsed.taskRepeatCfgIds);
  return {
    schema: 1,
    deviceId: typeof parsed.deviceId === 'string' && parsed.deviceId ? parsed.deviceId : fallbackDeviceId,
    year: typeof parsed.year === 'string' && /^\d{4}$/.test(parsed.year) ? parsed.year : fallbackYear,
    updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    sessions: Array.isArray(parsed.sessions) ? parsed.sessions.filter(isValidSessionTuple) : [],
    taskTitles: sanitizeStringMap(parsed.taskTitles),
    projectTitles: sanitizeStringMap(parsed.projectTitles),
    taskParents: sanitizeStringMap(parsed.taskParents),
    taskTags: sanitizeStringArrayMap(parsed.taskTags),
    tagTitles: sanitizeStringMap(parsed.tagTitles),
    ...(Object.keys(taskNotes).length > 0 ? { taskNotes } : {}),
    ...(Object.keys(taskRepeatCfgIds).length > 0 ? { taskRepeatCfgIds } : {}),
    dailyGoals: sanitizeNumberMap(parsed.dailyGoals),
    completions,
    reschedules,
    recurringEvents,
    recurringTitles: sanitizeStringMap(parsed.recurringTitles),
    planSnapshots: sanitizeStringArrayMap(parsed.planSnapshots),
  };
}

export function mergeYearlyArchive(
  target: YearlyArchiveBlob,
  incoming: YearlyArchiveBlob,
): YearlyArchiveBlob {
  const mergedNotes = mergeTaskNotes(target.taskNotes || {}, incoming.taskNotes || {}).merged;
  const mergedRepeatCfgIds: Record<string, string> = {
    ...(target.taskRepeatCfgIds || {}),
    ...(incoming.taskRepeatCfgIds || {}),
  };
  const merged: YearlyArchiveBlob = {
    schema: 1,
    deviceId: target.deviceId || incoming.deviceId,
    year: target.year || incoming.year,
    updatedAt: Math.max(target.updatedAt || 0, incoming.updatedAt || 0, Date.now()),
    sessions: deduplicateSessions([target.sessions, incoming.sessions]),
    taskTitles: { ...target.taskTitles, ...incoming.taskTitles },
    projectTitles: { ...target.projectTitles, ...incoming.projectTitles },
    taskParents: { ...target.taskParents, ...incoming.taskParents },
    taskTags: { ...target.taskTags },
    tagTitles: { ...target.tagTitles, ...incoming.tagTitles },
    ...(Object.keys(mergedNotes).length > 0 ? { taskNotes: mergedNotes } : {}),
    ...(Object.keys(mergedRepeatCfgIds).length > 0 ? { taskRepeatCfgIds: mergedRepeatCfgIds } : {}),
    dailyGoals: { ...target.dailyGoals },
    completions: mergeCompletionTuples(target.completions, incoming.completions),
    reschedules: mergeRescheduleTuples(target.reschedules, incoming.reschedules),
    recurringEvents: mergeRecurringEventTuples(target.recurringEvents, incoming.recurringEvents),
    recurringTitles: { ...target.recurringTitles, ...incoming.recurringTitles },
    planSnapshots: { ...target.planSnapshots },
  };
  mergeTaskTagsMap(merged.taskTags, incoming.taskTags);
  mergeDailyGoalsMap(merged.dailyGoals, incoming.dailyGoals);
  mergePlanSnapshotsMap(merged.planSnapshots, incoming.planSnapshots);
  return merged;
}

/**
 * Extracts sessions and telemetry older than `retentionMonths` into per-year archive blobs.
 * Leaves `blob.sessions` untouched so `applyRetentionRollup` can compute `MonthlySummary`
 * immediately afterwards, while removing expired telemetry arrays from `blob`.
 */
export function extractExpiredToYearlyArchives(
  blob: DeviceBlob,
  config: PluginConfig,
  nowMs: number,
  startOfNextDayDiffMs = 0,
  sourceNotes?: Record<string, string>,
): Map<string, YearlyArchiveBlob> {
  const cutoffMonth = subtractMonths(formatMonthKey(nowMs, startOfNextDayDiffMs), config.retentionMonths);
  const cutoffUpperSec = monthCutoffUpperBoundSec(cutoffMonth, startOfNextDayDiffMs);
  const byYear = new Map<string, YearlyArchiveBlob>();
  const ensure = (year: string): YearlyArchiveBlob => {
    let arch = byYear.get(year);
    if (!arch) {
      arch = createEmptyYearlyArchive(blob.deviceId, year);
      arch.updatedAt = nowMs;
      byYear.set(year, arch);
    }
    return arch;
  };

  for (let i = 0; i < blob.sessions.length; i++) {
    const s = blob.sessions[i];
    const startSec = s[SESSION_IDX.START_SEC];
    if (startSec >= cutoffUpperSec) continue;
    const month = formatMonthKey(startSec * 1000, startOfNextDayDiffMs);
    if (month < cutoffMonth) {
      ensure(month.slice(0, 4)).sessions.push(s);
    }
  }

  if (blob.completions?.length) {
    const kept: CompletionTuple[] = [];
    for (let i = 0; i < blob.completions.length; i++) {
      const c = blob.completions[i];
      if (c[0] < cutoffUpperSec) {
        const month = formatMonthKey(c[0] * 1000, startOfNextDayDiffMs);
        if (month < cutoffMonth) {
          ensure(month.slice(0, 4)).completions.push(c);
          continue;
        }
      }
      kept.push(c);
    }
    blob.completions = kept;
  }

  if (blob.reschedules?.length) {
    const kept: RescheduleTuple[] = [];
    for (let i = 0; i < blob.reschedules.length; i++) {
      const r = blob.reschedules[i];
      if (r[0] < cutoffUpperSec) {
        const month = formatMonthKey(r[0] * 1000, startOfNextDayDiffMs);
        if (month < cutoffMonth) {
          ensure(month.slice(0, 4)).reschedules.push(r);
          continue;
        }
      }
      kept.push(r);
    }
    blob.reschedules = kept;
  }

  if (blob.recurringEvents?.length) {
    const kept: RecurringEventTuple[] = [];
    for (const e of blob.recurringEvents) {
      const month = e[0].slice(0, 7);
      if (month < cutoffMonth) ensure(month.slice(0, 4)).recurringEvents.push(e);
      else kept.push(e);
    }
    blob.recurringEvents = kept;
  }

  if (blob.dailyGoals) {
    for (const [dayKey, goal] of Object.entries(blob.dailyGoals)) {
      if (dayKey.slice(0, 7) < cutoffMonth) {
        ensure(dayKey.slice(0, 4)).dailyGoals[dayKey] = goal;
        delete blob.dailyGoals[dayKey];
      }
    }
  }

  if (blob.planSnapshots) {
    for (const [dayKey, ids] of Object.entries(blob.planSnapshots)) {
      if (dayKey.slice(0, 7) < cutoffMonth) {
        ensure(dayKey.slice(0, 4)).planSnapshots[dayKey] = ids;
        delete blob.planSnapshots[dayKey];
      }
    }
  }

  // Copy referenced titles, parents, tags, and recurring titles into each archive year
  for (const arch of byYear.values()) {
    const taskIds = new Set<string>();
    const projectIds = new Set<string>();
    const recIds = new Set<string>();
    for (const s of arch.sessions) {
      if (s[SESSION_IDX.TASK_ID]) taskIds.add(s[SESSION_IDX.TASK_ID]);
      if (s[SESSION_IDX.PROJECT_ID]) projectIds.add(s[SESSION_IDX.PROJECT_ID]);
    }
    for (const c of arch.completions) {
      if (c[1]) taskIds.add(c[1]);
      if (c[2]) projectIds.add(c[2]);
    }
    for (const r of arch.reschedules) {
      if (r[1]) taskIds.add(r[1]);
      if (r[2]) projectIds.add(r[2]);
    }
    for (const e of arch.recurringEvents) {
      if (e[1]) recIds.add(e[1]);
    }
    for (const ids of Object.values(arch.planSnapshots)) {
      for (const tid of ids) if (tid) taskIds.add(tid);
    }
    for (const tid of Array.from(taskIds)) {
      const parentId = blob.taskParents?.[tid];
      if (parentId) {
        arch.taskParents[tid] = parentId;
        taskIds.add(parentId);
      }
    }
    const tagIds = new Set<string>();
    const archNotes: Record<string, string> = {};
    const archRepeatCfgIds: Record<string, string> = {};
    for (const tid of taskIds) {
      if (blob.taskTitles[tid]) arch.taskTitles[tid] = blob.taskTitles[tid];
      const tags = blob.taskTags?.[tid];
      if (tags?.length) {
        arch.taskTags[tid] = [...tags];
        for (const tagId of tags) tagIds.add(tagId);
      }
      const note = sourceNotes?.[tid];
      if (typeof note === 'string' && note.length > 0) archNotes[tid] = note;
      const repeatCfgId = blob.taskRepeatCfgIds?.[tid];
      if (repeatCfgId) archRepeatCfgIds[tid] = repeatCfgId;
    }
    if (Object.keys(archNotes).length > 0) arch.taskNotes = archNotes;
    if (Object.keys(archRepeatCfgIds).length > 0) arch.taskRepeatCfgIds = archRepeatCfgIds;
    for (const pid of projectIds) {
      if (blob.projectTitles[pid]) arch.projectTitles[pid] = blob.projectTitles[pid];
    }
    for (const tagId of tagIds) {
      if (blob.tagTitles?.[tagId]) arch.tagTitles[tagId] = blob.tagTitles[tagId];
    }
    for (const rid of recIds) {
      if (blob.recurringTitles?.[rid]) arch.recurringTitles[rid] = blob.recurringTitles[rid];
    }
  }

  return byYear;
}
