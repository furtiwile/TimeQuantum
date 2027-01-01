import {
  BackupExportOptions,
  BackupPayload,
  DeviceBlob,
  MergedStoreData,
  PLUGIN_VERSION,
  PluginConfig,
  SESSION_IDX,
  SessionTuple,
  UiPreferences,
} from '../../domain/types';
import {
  isValidSessionTuple,
  sanitizeHabitsMap,
  sanitizeNestedNumberMap,
  sanitizeNumberMap,
  sanitizeStringArray,
  sanitizeStringMap,
  sessionKey,
} from '../../domain/config';
import { hashValue64 } from '../../domain/hash';
import { addDays, formatDayKey, formatMonthKey, subtractMonths } from '../../domain/time';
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

export type BackupIntegrityStatus = 'verified' | 'legacy' | 'mismatch';

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries: Array<[string, unknown]> = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = obj[k];
    if (v === undefined) continue;
    entries.push([k, canonicalize(v)]);
  }
  return entries;
}

/** Computes a deterministic content fingerprint over a BackupPayload (excluding `integrityHash`). */
export function computeBackupIntegrityHash(payload: BackupPayload): string {
  const { integrityHash: _ignored, ...rest } = payload;
  const nonEmpty = (obj: Record<string, unknown> | undefined): Record<string, unknown> | undefined =>
    obj && Object.keys(obj).length > 0 ? obj : undefined;
  const nonEmptyArr = <T>(arr: T[] | undefined): T[] | undefined => (arr && arr.length > 0 ? arr : undefined);

  return hashValue64(
    canonicalize({
      schema: rest.schema,
      exportedAt: rest.exportedAt,
      pluginVersion: rest.pluginVersion,
      sessions: rest.sessions,
      summaries: rest.summaries,
      summariesByDevice: nonEmpty(rest.summariesByDevice as Record<string, unknown> | undefined),
      prefs: rest.prefs,
      taskTitles: rest.taskTitles,
      projectTitles: rest.projectTitles,
      taskParents: nonEmpty(rest.taskParents),
      taskTags: nonEmpty(rest.taskTags as Record<string, unknown> | undefined),
      tagTitles: nonEmpty(rest.tagTitles),
      taskRepeatCfgIds: nonEmpty(rest.taskRepeatCfgIds),
      dailyGoals: nonEmpty(rest.dailyGoals as Record<string, unknown> | undefined),
      completions: nonEmptyArr(rest.completions),
      reschedules: nonEmptyArr(rest.reschedules),
      recurringEvents: nonEmptyArr(rest.recurringEvents),
      recurringTitles: nonEmpty(rest.recurringTitles),
      pendingRecurring: nonEmpty(rest.pendingRecurring as Record<string, unknown> | undefined),
      planSnapshots: nonEmpty(rest.planSnapshots as Record<string, unknown> | undefined),
      deviceBuckets: nonEmptyArr(rest.deviceBuckets),
      taskNotes: nonEmpty(rest.taskNotes),
      noteUpdatedAt: nonEmpty(rest.noteUpdatedAt as Record<string, unknown> | undefined),
      habits: nonEmpty(
        rest.habits && Object.keys(rest.habits).length > 0
          ? (sanitizeHabitsMap(rest.habits) as Record<string, unknown>)
          : undefined,
      ),
      habitEditUpdatedAt: nonEmpty(rest.habitEditUpdatedAt as Record<string, unknown> | undefined),
      deletedHabitIds: nonEmptyArr(rest.deletedHabitIds),
      deletedSessionKeys: nonEmptyArr(rest.deletedSessionKeys),
    }),
  );
}

/** Checks a backup's embedded checksum, returning `legacy` when absent. */
export function verifyBackupIntegrity(payload: BackupPayload): BackupIntegrityStatus {
  if (!payload.integrityHash || typeof payload.integrityHash !== 'string') return 'legacy';
  return computeBackupIntegrityHash(payload) === payload.integrityHash ? 'verified' : 'mismatch';
}

/** Computes a lightweight fingerprint of all restorable store data to detect changes since last backup. */
export function computeStoreBackupHash(store: MergedStoreData): string {
  return hashValue64(
    canonicalize({
      sessions: store.sessions,
      summaries: store.summaries,
      taskTitles: store.taskTitles,
      projectTitles: store.projectTitles,
      taskNotes: store.taskNotes,
      noteUpdatedAt: store.noteUpdatedAt,
      habits: store.habits,
      taskTags: store.taskTags,
      taskRepeatCfgIds: store.taskRepeatCfgIds,
      dailyGoals: store.dailyGoals,
      completions: store.completions,
      reschedules: store.reschedules,
      recurringEvents: store.recurringEvents,
      planSnapshots: store.planSnapshots,
      deletedHabitIds: store.deletedHabitIds,
      deletedSessionKeys: store.deletedSessionKeys,
      archiveYears: store.archiveInfo?.years || [],
    }),
  );
}

function rangeLowerBoundDay(range: BackupExportOptions['range'], todayStr: string): string | null {
  if (!range || range === 'all') return null;
  if (range === 'month') return `${todayStr.slice(0, 7)}-01`;
  if (range === 'year') return `${todayStr.slice(0, 4)}-01-01`;
  return addDays(todayStr, -89);
}

export function buildBackupPayload(
  store: MergedStoreData,
  nowMs: number,
  prefs?: UiPreferences,
  options?: BackupExportOptions,
  deviceId?: string,
  startOfNextDayDiffMs = 0,
): BackupPayload {
  const includeSessions = options?.includeSessions !== false;
  const includeNotes = options?.includeNotes !== false;
  const includeHabits = options?.includeHabits !== false;
  const includeTelemetry = options?.includeTelemetry !== false;
  const includePrefs = options?.includePrefs !== false && Boolean(prefs);
  const range = options?.range || 'all';
  const deviceScope = options?.deviceScope || 'all';
  const ownId = deviceId || store.ownDeviceId;
  const todayStr = formatDayKey(nowMs, startOfNextDayDiffMs);
  const minDay = rangeLowerBoundDay(range, todayStr);
  const minMonth = minDay ? minDay.slice(0, 7) : null;

  let sessions = includeSessions ? store.sessions : [];
  if (includeSessions && deviceScope === 'this_device' && ownId) {
    const ownBucket = store.deviceBuckets.find((b) => b.deviceId === ownId);
    sessions = ownBucket ? ownBucket.sessions : [];
  }
  if (includeSessions && minDay) {
    sessions = sessions.filter((s) => formatDayKey(s[SESSION_IDX.START_SEC] * 1000, startOfNextDayDiffMs) >= minDay);
  }

  let summaries = includeSessions ? store.summaries : {};
  let summariesByDevice = includeSessions ? store.summariesByDevice : undefined;
  if (includeSessions && deviceScope === 'this_device' && ownId && store.summariesByDevice) {
    summaries = store.summariesByDevice[ownId] || {};
    summariesByDevice = { [ownId]: summaries };
  }
  if (includeSessions && minMonth) {
    const filtered: typeof summaries = {};
    for (const [m, sum] of Object.entries(summaries)) {
      if (m >= minMonth) filtered[m] = sum;
    }
    summaries = filtered;
    if (summariesByDevice) {
      const byDev: typeof summariesByDevice = {};
      for (const [dev, map] of Object.entries(summariesByDevice)) {
        const sub: typeof summaries = {};
        for (const [m, sum] of Object.entries(map)) {
          if (m >= minMonth) sub[m] = sum;
        }
        if (Object.keys(sub).length > 0) byDev[dev] = sub;
      }
      summariesByDevice = byDev;
    }
  }

  const deviceBuckets =
    includeSessions && deviceScope === 'this_device' && ownId
      ? store.deviceBuckets.filter((b) => b.deviceId === ownId)
      : includeSessions
        ? store.deviceBuckets
        : [];

  let habits = includeHabits ? store.habits : {};
  if (includeHabits && minDay) {
    const scoped: typeof habits = {};
    for (const [id, h] of Object.entries(habits)) {
      const countOnDay: Record<string, number> = {};
      for (const [d, v] of Object.entries(h.countOnDay)) {
        if (d >= minDay) countOnDay[d] = v;
      }
      scoped[id] = { ...h, countOnDay };
    }
    habits = scoped;
  }

  let dailyGoals = includeTelemetry ? store.dailyGoals : {};
  let completions = includeTelemetry ? store.completions : [];
  let reschedules = includeTelemetry ? store.reschedules : [];
  let recurringEvents = includeTelemetry ? store.recurringEvents : [];
  let planSnapshots = includeTelemetry ? store.planSnapshots : {};
  if (includeTelemetry && minDay) {
    dailyGoals = Object.fromEntries(Object.entries(dailyGoals).filter(([d]) => d >= minDay));
    planSnapshots = Object.fromEntries(Object.entries(planSnapshots).filter(([d]) => d >= minDay));
    const minSec = Math.floor(new Date(Number(minDay.slice(0, 4)), Number(minDay.slice(5, 7)) - 1, Number(minDay.slice(8, 10))).getTime() / 1000);
    completions = completions.filter((c) => c[0] >= minSec);
    reschedules = reschedules.filter((r) => r[0] >= minSec);
    recurringEvents = recurringEvents.filter((e) => e[1] >= minDay);
  }

  const taskIdsNeeded = new Set<string>();
  const projectIdsNeeded = new Set<string>();
  if (minDay || !includeSessions || !includeNotes) {
    for (const s of sessions) {
      if (s[SESSION_IDX.TASK_ID]) taskIdsNeeded.add(s[SESSION_IDX.TASK_ID]);
      if (s[SESSION_IDX.PROJECT_ID]) projectIdsNeeded.add(s[SESSION_IDX.PROJECT_ID]);
    }
    if (includeNotes) {
      for (const tid of Object.keys(store.taskNotes)) taskIdsNeeded.add(tid);
    }
  }
  const keepFullTitles = includeSessions && !minDay && deviceScope === 'all';
  const taskTitles = keepFullTitles
    ? store.taskTitles
    : Object.fromEntries(Object.entries(store.taskTitles).filter(([id]) => taskIdsNeeded.has(id)));
  const projectTitles = keepFullTitles
    ? store.projectTitles
    : Object.fromEntries(Object.entries(store.projectTitles).filter(([id]) => projectIdsNeeded.has(id)));

  const payload: BackupPayload = {
    schema: 1,
    exportedAt: new Date(nowMs).toISOString(),
    pluginVersion: PLUGIN_VERSION,
    sessions,
    summaries,
    ...(summariesByDevice ? { summariesByDevice } : {}),
    ...(includePrefs && prefs ? { prefs } : {}),
    taskTitles,
    projectTitles,
    taskParents: includeSessions ? store.taskParents : {},
    taskTags: includeTelemetry || includeSessions ? store.taskTags : {},
    tagTitles: includeTelemetry || includeSessions ? store.tagTitles : {},
    ...(store.taskRepeatCfgIds && (includeSessions || includeTelemetry)
      ? { taskRepeatCfgIds: store.taskRepeatCfgIds }
      : {}),
    dailyGoals,
    completions,
    reschedules,
    recurringEvents,
    recurringTitles: includeTelemetry ? store.recurringTitles : {},
    pendingRecurring: includeTelemetry ? store.pendingRecurring : {},
    planSnapshots,
    deviceBuckets,
    taskNotes: includeNotes ? store.taskNotes : {},
    ...(includeNotes && store.noteUpdatedAt && Object.keys(store.noteUpdatedAt).length > 0
      ? { noteUpdatedAt: store.noteUpdatedAt }
      : {}),
    habits,
    deletedHabitIds: includeHabits ? store.deletedHabitIds : [],
    deletedSessionKeys: includeSessions ? store.deletedSessionKeys : [],
  };
  payload.integrityHash = computeBackupIntegrityHash(payload);
  return payload;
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
export function mergeBackupIntoBlob(
  blob: DeviceBlob,
  payload: BackupPayload,
  startOfNextDayDiffMs = 0,
): { addedSessions: number } {
  const deletedSessSet = new Set([...(blob.deletedSessionKeys || []), ...sanitizeStringArray(payload.deletedSessionKeys)]);
  blob.deletedSessionKeys = Array.from(deletedSessSet).sort();
  const liveExisting = blob.sessions.filter((s) => !deletedSessSet.has(sessionKey(s)));
  const existingDedup = deduplicateSessions([liveExisting]);
  const incomingSessions = Array.isArray(payload.sessions)
    ? payload.sessions.filter(isValidSessionTuple).filter((s) => !deletedSessSet.has(sessionKey(s)))
    : [];
  blob.sessions = deduplicateSessions([existingDedup, incomingSessions]);
  const addedSessions = Math.max(0, blob.sessions.length - existingDedup.length);

  let summarySource: BackupPayload['summaries'] | undefined;
  if (payload.summariesByDevice?.[blob.deviceId]) {
    summarySource = payload.summariesByDevice[blob.deviceId];
  } else if (!payload.summariesByDevice) {
    summarySource = payload.summaries;
  } else if (payload.summaries && typeof payload.summaries === 'object') {
    const monthsWithRawSessions = new Set<string>();
    for (let i = 0; i < incomingSessions.length; i++) {
      monthsWithRawSessions.add(
        formatMonthKey(incomingSessions[i][SESSION_IDX.START_SEC] * 1000, startOfNextDayDiffMs),
      );
    }
    summarySource = {};
    for (const [month, summary] of Object.entries(payload.summaries)) {
      if (!monthsWithRawSessions.has(month)) {
        summarySource[month] = summary;
      }
    }
  }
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
  if (payload.habitEditUpdatedAt) {
    const incomingHabitTs = sanitizeNestedNumberMap(payload.habitEditUpdatedAt);
    if (!blob.habitEditUpdatedAt) blob.habitEditUpdatedAt = {};
    for (const [hid, dayMap] of Object.entries(incomingHabitTs)) {
      const dst = blob.habitEditUpdatedAt[hid] || (blob.habitEditUpdatedAt[hid] = {});
      for (const [d, tsVal] of Object.entries(dayMap)) {
        if (tsVal > (dst[d] ?? -1)) dst[d] = tsVal;
      }
    }
  }
  if (payload.habits) {
    blob.habits = mergeHabits(
      blob.habits || {},
      sanitizeHabitsMap(payload.habits),
      deletedSet,
      blob.habitEditUpdatedAt,
      payload.habitEditUpdatedAt,
    ).merged;
  }
  Object.assign(blob.taskTitles, sanitizeStringMap(payload.taskTitles));
  Object.assign(blob.projectTitles, sanitizeStringMap(payload.projectTitles));
  if (payload.taskParents) {
    if (!blob.taskParents) blob.taskParents = {};
    Object.assign(blob.taskParents, sanitizeStringMap(payload.taskParents));
  }
  if (payload.taskRepeatCfgIds) {
    if (!blob.taskRepeatCfgIds) blob.taskRepeatCfgIds = {};
    Object.assign(blob.taskRepeatCfgIds, sanitizeStringMap(payload.taskRepeatCfgIds));
  }
  if (payload.noteUpdatedAt) {
    const incomingNoteTs = sanitizeNumberMap(payload.noteUpdatedAt);
    if (!blob.noteUpdatedAt) blob.noteUpdatedAt = {};
    for (const [tid, tsVal] of Object.entries(incomingNoteTs)) {
      if (tsVal > (blob.noteUpdatedAt[tid] ?? -1)) blob.noteUpdatedAt[tid] = tsVal;
    }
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
