import {
  BackupPayload,
  DeviceBlob,
  MergedStoreData,
  PLUGIN_VERSION,
  PluginConfig,
  SESSION_IDX,
  SessionTuple,
} from '../../domain/types';
import { isValidSessionTuple, sanitizeHabitsMap, sanitizeStringArray, sanitizeStringMap } from '../../domain/config';
import { formatMonthKey, subtractMonths } from '../../domain/time';
import { cloneSummary, deduplicateSessions } from './retentionService';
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

export function buildBackupPayload(store: MergedStoreData, nowMs: number): BackupPayload {
  return {
    schema: 1,
    exportedAt: new Date(nowMs).toISOString(),
    pluginVersion: PLUGIN_VERSION,
    sessions: store.sessions,
    summaries: store.summaries,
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

/** Idempotent backup merge: keeps whichever summary has more tracked `workSec` per month. */
export function mergeBackupIntoBlob(blob: DeviceBlob, payload: BackupPayload): { addedSessions: number } {
  const before = blob.sessions.length;
  const incomingSessions = Array.isArray(payload.sessions) ? payload.sessions.filter(isValidSessionTuple) : [];
  blob.sessions = deduplicateSessions([blob.sessions, incomingSessions]);

  if (payload.summaries && typeof payload.summaries === 'object') {
    for (const [month, incoming] of Object.entries(payload.summaries)) {
      const existing = blob.summaries[month];
      if (!existing || (incoming.workSec || 0) > (existing.workSec || 0)) {
        blob.summaries[month] = cloneSummary(incoming);
      }
    }
  }
  const deletedSet = new Set([...(blob.deletedHabitIds || []), ...sanitizeStringArray(payload.deletedHabitIds)]);
  blob.deletedHabitIds = Array.from(deletedSet).sort();
  const deletedSessSet = new Set([...(blob.deletedSessionKeys || []), ...sanitizeStringArray(payload.deletedSessionKeys)]);
  blob.deletedSessionKeys = Array.from(deletedSessSet).sort();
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
  return { addedSessions: Math.max(0, blob.sessions.length - before) };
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
  const hasPrevData = sessions.some(
    (s) => formatMonthKey(s[SESSION_IDX.START_SEC] * 1000, startOfNextDayDiffMs) === prevMonth,
  );
  return hasPrevData ? prevMonth : null;
}
