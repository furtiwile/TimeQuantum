import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate';
import {
  BackupPayload,
  DeviceSessionBucket,
  HabitRecord,
  PendingRecurringEntry,
  SESSION_IDX,
  SESSION_KIND,
  SessionTuple,
} from '../../domain/types';
import {
  isValidSessionTuple,
  normalizePrefs,
  sanitizeCompletionTuples,
  sanitizeHabitsMap,
  sanitizeNestedNumberMap,
  sanitizeNumberMap,
  sanitizeRecurringEventTuples,
  sanitizeRescheduleTuples,
  sanitizeStringArray,
  sanitizeStringMap,
  sanitizeSummariesByDevice,
  sanitizeSummariesMap,
} from '../../domain/config';
import { formatDayKey, formatIsoLocalTimestamp } from '../../domain/time';

export function serializeBackupJson(payload: BackupPayload): string {
  return JSON.stringify(payload, null, 2);
}

/** Compresses a BackupPayload into a standard `.json.gz` Uint8Array. */
export function compressBackupGzip(payload: BackupPayload): Uint8Array {
  return gzipSync(strToU8(serializeBackupJson(payload)), { level: 9 });
}

/** Parses either a gzip-compressed `.json.gz` or plain `.json` backup file from raw bytes. */
export function parseBackupFileBytes(bytes: Uint8Array): BackupPayload {
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  const text = isGzip ? strFromU8(gunzipSync(bytes)) : strFromU8(bytes);
  return parseBackupJson(text);
}

export function parseBackupJson(raw: string): BackupPayload {
  const parsed = JSON.parse(raw) as Partial<BackupPayload>;
  if (!parsed || typeof parsed !== 'object' || parsed.schema !== 1) {
    throw new Error('Invalid backup format: expected TimeQuantum schema v1 JSON.');
  }
  if (!Array.isArray(parsed.sessions)) {
    throw new Error('Invalid backup format: missing sessions array.');
  }
  const taskTags: Record<string, string[]> = {};
  if (parsed.taskTags && typeof parsed.taskTags === 'object') {
    for (const [tid, tags] of Object.entries(parsed.taskTags)) {
      if (Array.isArray(tags)) taskTags[tid] = sanitizeStringArray(tags);
    }
  }
  const dailyGoals: Record<string, number> = {};
  if (parsed.dailyGoals && typeof parsed.dailyGoals === 'object') {
    for (const [day, mins] of Object.entries(parsed.dailyGoals)) {
      if (typeof mins === 'number' && Number.isFinite(mins) && mins > 0) dailyGoals[day] = Math.round(mins);
    }
  }
  const planSnapshots: Record<string, string[]> = {};
  if (parsed.planSnapshots && typeof parsed.planSnapshots === 'object') {
    for (const [day, ids] of Object.entries(parsed.planSnapshots)) {
      if (Array.isArray(ids)) planSnapshots[day] = sanitizeStringArray(ids);
    }
  }
  const completions = sanitizeCompletionTuples(parsed.completions);
  const reschedules = sanitizeRescheduleTuples(parsed.reschedules);
  const recurringEvents = sanitizeRecurringEventTuples(parsed.recurringEvents);
  const deviceBuckets: DeviceSessionBucket[] = Array.isArray(parsed.deviceBuckets)
    ? parsed.deviceBuckets
        .filter(
          (b): b is DeviceSessionBucket =>
            Boolean(b) &&
            typeof b === 'object' &&
            typeof b.deviceId === 'string' &&
            Array.isArray(b.sessions),
        )
        .map((b) => ({
          deviceId: b.deviceId,
          label: typeof b.label === 'string' ? b.label : b.deviceId.slice(0, 8),
          sessions: b.sessions.filter(isValidSessionTuple),
        }))
    : [];

  const pendingRecurring: Record<string, PendingRecurringEntry> = {};
  if (parsed.pendingRecurring && typeof parsed.pendingRecurring === 'object') {
    for (const [k, entry] of Object.entries(parsed.pendingRecurring)) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof entry.taskId === 'string' &&
        typeof entry.repeatCfgId === 'string' &&
        typeof entry.dueDay === 'string'
      ) {
        pendingRecurring[k] = {
          taskId: entry.taskId,
          repeatCfgId: entry.repeatCfgId,
          dueDay: entry.dueDay,
          title: typeof entry.title === 'string' ? entry.title : entry.repeatCfgId,
        };
      }
    }
  }

  const taskRepeatCfgIds = sanitizeStringMap(parsed.taskRepeatCfgIds);
  const noteUpdatedAt = sanitizeNumberMap(parsed.noteUpdatedAt);
  const habitEditUpdatedAt = sanitizeNestedNumberMap(parsed.habitEditUpdatedAt);

  return {
    schema: 1,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    pluginVersion: typeof parsed.pluginVersion === 'string' ? parsed.pluginVersion : 'unknown',
    ...(typeof parsed.integrityHash === 'string' && parsed.integrityHash.length > 0
      ? { integrityHash: parsed.integrityHash }
      : {}),
    sessions: parsed.sessions.filter(isValidSessionTuple),
    summaries: sanitizeSummariesMap(parsed.summaries),
    ...(parsed.summariesByDevice && typeof parsed.summariesByDevice === 'object' && !Array.isArray(parsed.summariesByDevice)
      ? { summariesByDevice: sanitizeSummariesByDevice(parsed.summariesByDevice) }
      : {}),
    ...(parsed.prefs && typeof parsed.prefs === 'object' ? { prefs: normalizePrefs(parsed.prefs) } : {}),
    taskTitles: sanitizeStringMap(parsed.taskTitles),
    projectTitles: sanitizeStringMap(parsed.projectTitles),
    taskParents: sanitizeStringMap(parsed.taskParents),
    taskTags,
    tagTitles: sanitizeStringMap(parsed.tagTitles),
    ...(Object.keys(taskRepeatCfgIds).length > 0 ? { taskRepeatCfgIds } : {}),
    dailyGoals,
    completions,
    reschedules,
    recurringEvents,
    recurringTitles: sanitizeStringMap(parsed.recurringTitles),
    pendingRecurring,
    planSnapshots,
    deviceBuckets,
    taskNotes: sanitizeStringMap(parsed.taskNotes),
    ...(Object.keys(noteUpdatedAt).length > 0 ? { noteUpdatedAt } : {}),
    habits: sanitizeHabitsMap(parsed.habits),
    ...(Object.keys(habitEditUpdatedAt).length > 0 ? { habitEditUpdatedAt } : {}),
    deletedHabitIds: sanitizeStringArray(parsed.deletedHabitIds),
    deletedSessionKeys: sanitizeStringArray(parsed.deletedSessionKeys),
  };
}

function escapeCsvCell(value: string): string {
  const neutralized = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(neutralized) ? `"${neutralized.replace(/"/g, '""')}"` : neutralized;
}

export function buildSessionsCsv(
  sessions: SessionTuple[],
  taskTitles: Record<string, string>,
  projectTitles: Record<string, string>,
  startOfNextDayDiffMs = 0,
): string {
  const header = ['date', 'start', 'end', 'duration_min', 'task_id', 'task', 'project_id', 'project', 'kind'];
  const rows: string[] = [header.join(',')];

  let isSorted = true;
  for (let i = 1; i < sessions.length; i++) {
    if (sessions[i][SESSION_IDX.START_SEC] < sessions[i - 1][SESSION_IDX.START_SEC]) {
      isSorted = false;
      break;
    }
  }
  const sorted = isSorted ? sessions : [...sessions].sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);
  for (const [startSec, durSec, taskId, projId, kind] of sorted) {
    const startMs = startSec * 1000;
    const endMs = (startSec + durSec) * 1000;
    const kindLabel =
      kind === SESSION_KIND.WORK ? 'work' : kind === SESSION_KIND.BREAK ? 'break' : 'idle_discarded';
    const cells = [
      formatDayKey(startMs, startOfNextDayDiffMs),
      formatIsoLocalTimestamp(startMs),
      formatIsoLocalTimestamp(endMs),
      (durSec / 60).toFixed(2),
      taskId,
      taskTitles[taskId] || '',
      projId,
      projectTitles[projId] || '',
      kindLabel,
    ];
    rows.push(cells.map(escapeCsvCell).join(','));
  }

  return rows.join('\n');
}

export function buildHabitsCsv(habits: Record<string, HabitRecord>): string {
  const header = ['date', 'habit_id', 'habit', 'type', 'value'];
  const entries: Array<[string, string, string, string, string]> = [];
  for (const h of Object.values(habits)) {
    for (const [dayKey, value] of Object.entries(h.countOnDay || {})) {
      if (!Number.isFinite(value) || value === 0) continue;
      entries.push([dayKey, h.id, h.title || h.id, h.type || 'ClickCounter', String(value)]);
    }
  }
  entries.sort((a, b) => (a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[2].localeCompare(b[2])));
  const rows: string[] = [header.join(',')];
  for (const cells of entries) {
    rows.push(cells.map(escapeCsvCell).join(','));
  }
  return rows.join('\n');
}
