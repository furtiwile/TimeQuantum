import {
  BackupPayload,
  DeviceBlob,
  MergedStoreData,
  PLUGIN_VERSION,
  PluginConfig,
  SESSION_IDX,
  SessionTuple,
  UiPreferences,
} from '../../domain/types';
import { isValidSessionTuple, sanitizeHabitsMap, sanitizeStringArray, sanitizeStringMap, sessionKey } from '../../domain/config';
import { formatDayKey, formatMonthKey, subtractMonths } from '../../domain/time';
import { findSortedRangeBounds } from '../analytics/indexing';
import { cloneSummary, deduplicateSessions, monthCutoffUpperBoundSec } from './retentionService';
import { mergeHabits } from './habitStore';
import {
  mergeCompletionTuples,
  mergeDailyGoalsMap,
  mergePendingRecurringMap,
  mergePlanSnapshotsMap,
  mergeRecurringEventTuples,
  mergeRescheduleTuples,
  mergeTaskTagsMap,
} from './mergeHelpers';

export interface BackupPreview {
  totalSessions: number;
  newSessions: number;
  habitCount: number;
  noteCount: number;
  hasPrefs: boolean;
  oldestDay: string | null;
  newestDay: string | null;
}

export function buildBackupPayload(
  store: MergedStoreData,
  nowMs: number,
  prefs?: UiPreferences,
): BackupPayload {
  return {
    schema: 1,
    exportedAt: new Date(nowMs).toISOString(),
    pluginVersion: PLUGIN_VERSION,
    sessions: store.sessions,
    summaries: store.summaries,
    summariesByDevice: store.summariesByDevice,
    ...(prefs ? { prefs } : {}),
    taskTitles: store.taskTitles,
    projectTitles: store.projectTitles,
    taskParents: store.taskParents,
    taskTags: store.taskTags,
    tagTitles: store.tagTitles,
    dailyGoals: store.dailyGoals,
    completions: store.completions,
    reschedules: store.reschedules,
    recurringEvents: store.recurringEvents,
    recurringTitles: store.recurringTitles,
    pendingRecurring: store.pendingRecurring,
    planSnapshots: store.planSnapshots,
    deviceBuckets: store.deviceBuckets,
    taskNotes: store.taskNotes,
    habits: store.habits,
    deletedHabitIds: store.deletedHabitIds,
    deletedSessionKeys: store.deletedSessionKeys,
  };
}

export function summarizeBackupPreview(
  payload: BackupPayload,
  existingSessions: SessionTuple[],
  startOfNextDayDiffMs = 0,
): BackupPreview {
  const existingKeys = new Set(existingSessions.map(sessionKey));
  let newSessions = 0;
  let minSec = Infinity;
  let maxSec = -Infinity;
  for (const s of payload.sessions) {
    if (!existingKeys.has(sessionKey(s))) newSessions += 1;
    if (s[SESSION_IDX.START_SEC] < minSec) minSec = s[SESSION_IDX.START_SEC];
    if (s[SESSION_IDX.START_SEC] > maxSec) maxSec = s[SESSION_IDX.START_SEC];
  }
  return {
    totalSessions: payload.sessions.length,
    newSessions,
    habitCount: Object.keys(payload.habits || {}).length,
    noteCount: Object.keys(payload.taskNotes || {}).length,
    hasPrefs: Boolean(payload.prefs),
    oldestDay: Number.isFinite(minSec) ? formatDayKey(minSec * 1000, startOfNextDayDiffMs) : null,
    newestDay: Number.isFinite(maxSec) ? formatDayKey(maxSec * 1000, startOfNextDayDiffMs) : null,
  };
}

/** Idempotent backup merge: uses per-device summaries when present to prevent multi-device double-counting. */
export function mergeBackupIntoBlob(blob: DeviceBlob, payload: BackupPayload): { addedSessions: number } {
  const deletedSessSet = new Set([...(blob.deletedSessionKeys || []), ...sanitizeStringArray(payload.deletedSessionKeys)]);
  blob.deletedSessionKeys = Array.from(deletedSessSet).sort();
  const liveExisting = blob.sessions.filter((s) => !deletedSessSet.has(sessionKey(s)));
  const existingDedup = deduplicateSessions([liveExisting]);
  const incomingSessions = Array.isArray(payload.sessions)
    ? payload.sessions.filter(isValidSessionTuple).filter((s) => !deletedSessSet.has(sessionKey(s)))
    : [];
  blob.sessions = deduplicateSessions([existingDedup, incomingSessions]);
  const addedSessions = Math.max(0, blob.sessions.length - existingDedup.length);

  const summarySource = payload.summariesByDevice?.[blob.deviceId] ?? (payload.summariesByDevice ? undefined : payload.summaries);
  if (summarySource && typeof summarySource === 'object') {
    for (const [month, incoming] of Object.entries(summarySource)) {
      const existing = blob.summaries[month];
      if (!existing || (incoming.workSec || 0) > (existing.workSec || 0)) {
        blob.summaries[month] = cloneSummary(incoming);
      }
    }
  }
  const deletedSet = new Set([...(blob.deletedHabitIds || []), ...sanitizeStringArray(payload.deletedHabitIds)]);
  blob.deletedHabitIds = Array.from(deletedSet).sort();
  if (payload.habits) {
    blob.habits = mergeHabits(blob.habits || {}, sanitizeHabitsMap(payload.habits), deletedSet).merged;
  }
  Object.assign(blob.taskTitles, sanitizeStringMap(payload.taskTitles));
  Object.assign(blob.projectTitles, sanitizeStringMap(payload.projectTitles));
  if (payload.taskParents) {
    if (!blob.taskParents) blob.taskParents = {};
    Object.assign(blob.taskParents, sanitizeStringMap(payload.taskParents));
  }
  if (payload.taskTags) {
    if (!blob.taskTags) blob.taskTags = {};
    mergeTaskTagsMap(blob.taskTags, payload.taskTags);
  }
  if (payload.tagTitles) {
    if (!blob.tagTitles) blob.tagTitles = {};
    Object.assign(blob.tagTitles, sanitizeStringMap(payload.tagTitles));
  }
  if (payload.dailyGoals) {
    if (!blob.dailyGoals) blob.dailyGoals = {};
    mergeDailyGoalsMap(blob.dailyGoals, payload.dailyGoals);
  }
  if (payload.recurringTitles) {
    if (!blob.recurringTitles) blob.recurringTitles = {};
    Object.assign(blob.recurringTitles, sanitizeStringMap(payload.recurringTitles));
  }
  if (payload.pendingRecurring) {
    if (!blob.pendingRecurring) blob.pendingRecurring = {};
    mergePendingRecurringMap(blob.pendingRecurring, payload.pendingRecurring);
  }
  if (payload.planSnapshots) {
    if (!blob.planSnapshots) blob.planSnapshots = {};
    mergePlanSnapshotsMap(blob.planSnapshots, payload.planSnapshots);
  }
  if (Array.isArray(payload.completions)) {
    blob.completions = mergeCompletionTuples(blob.completions, payload.completions);
  }
  if (Array.isArray(payload.reschedules)) {
    blob.reschedules = mergeRescheduleTuples(blob.reschedules, payload.reschedules);
  }
  if (Array.isArray(payload.recurringEvents)) {
    blob.recurringEvents = mergeRecurringEventTuples(blob.recurringEvents, payload.recurringEvents);
  }
  blob.updatedAt = Date.now();
  return { addedSessions };
}

/** Returns previous month (`YYYY-MM`) if a monthly backup prompt is due, else `null`. */
export function getDueAutoBackupMonth(
  config: PluginConfig,
  currentMonthKey: string,
  lastBackedUpMonth: string | null,
  sessions: SessionTuple[],
  startOfNextDayDiffMs = 0,
): string | null {
  if (!config.autoMonthlyBackup) return null;
  const prevMonth = subtractMonths(currentMonthKey, 1);
  if (lastBackedUpMonth === prevMonth) return null;
  const y = Number(prevMonth.slice(0, 4));
  const m = Number(prevMonth.slice(5, 7));
  const minSec = Math.floor((new Date(y, m - 1, 1).getTime() + startOfNextDayDiffMs) / 1000) - 172_800;
  const maxSec = monthCutoffUpperBoundSec(prevMonth, startOfNextDayDiffMs);
  const bounds = findSortedRangeBounds(sessions, minSec, maxSec);
  const start = bounds ? bounds[0] : 0;
  const end = bounds ? bounds[1] : sessions.length;
  for (let i = start; i < end; i++) {
    const startSec = sessions[i][SESSION_IDX.START_SEC];
    if (!bounds && (startSec < minSec || startSec > maxSec)) continue;
    if (formatMonthKey(startSec * 1000, startOfNextDayDiffMs) === prevMonth) {
      return prevMonth;
    }
  }
  return null;
}
