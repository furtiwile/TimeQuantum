import {
  BREAK_BUCKET_EDGES_SEC,
  BackupPayload,
  CompletionTuple,
  DeviceBlob,
  HabitRecord,
  MergedStoreData,
  MonthlySummary,
  PendingRecurringEntry,
  PLUGIN_VERSION,
  PluginConfig,
  RECURRING_OUTCOME,
  RecurringEventTuple,
  RescheduleTuple,
  SESSION_BUCKET_EDGES_SEC,
  SESSION_IDX,
  SESSION_KIND,
  SessionTuple,
} from '../domain/types';
import { bucketIndex, isValidSessionTuple, sanitizeHabitsMap, sanitizeStringArray, sanitizeStringMap } from '../domain/config';
import { formatDayKey, formatMonthKey, subtractMonths } from '../domain/time';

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
  const overlapsExplicit = (startSec: number, endSec: number): boolean =>
    explicitBreaks.some((eb) => startSec < eb.endSec && endSec > eb.startSec);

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
        if (gap > 0 && gap <= maxGapSec && !overlapsExplicit(prevEnd, startSec)) {
          sum.breakSec += gap;
          sum.breakCount += 1;
          sum.breakBuckets[bucketIndex(gap, BREAK_BUCKET_EDGES_SEC)] += 1;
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
  for (const pid of Object.keys(blob.projectTitles)) {
    if (!usedProjects.has(pid)) delete blob.projectTitles[pid];
  }
}

/** Idempotently merges long-term habit records, skipping tombstoned `excludedIds`. */
export function mergeHabits(
  target: Record<string, HabitRecord>,
  incoming: Record<string, HabitRecord>,
  excludedIds?: ReadonlySet<string>,
): { merged: Record<string, HabitRecord>; changed: boolean } {
  const merged: Record<string, HabitRecord> = {};
  for (const [id, h] of Object.entries(target)) {
    if (excludedIds?.has(id)) continue;
    merged[id] = { id: h.id, title: h.title, type: h.type, isEnabled: h.isEnabled ?? true, countOnDay: { ...h.countOnDay } };
  }
  let changed = false;

  for (const [id, inc] of Object.entries(incoming)) {
    if (excludedIds?.has(id)) continue;
    if (!merged[id]) {
      merged[id] = { id: inc.id, title: inc.title, type: inc.type, isEnabled: inc.isEnabled ?? true, countOnDay: { ...inc.countOnDay } };
      changed = true;
      continue;
    }
    const cur = merged[id];
    if (inc.title && inc.title !== cur.title) {
      cur.title = inc.title;
      changed = true;
    }
    if (inc.type && inc.type !== cur.type) {
      cur.type = inc.type;
      changed = true;
    }
    if (typeof inc.isEnabled === 'boolean' && inc.isEnabled !== cur.isEnabled) {
      cur.isEnabled = inc.isEnabled;
      changed = true;
    }
    for (const [day, val] of Object.entries(inc.countOnDay)) {
      if ((cur.countOnDay[day] ?? -1) < val) {
        cur.countOnDay[day] = val;
        changed = true;
      }
    }
  }
  return { merged, changed };
}

export function deleteHabitFromBlob(blob: DeviceBlob, habitId: string): void {
  const set = new Set(blob.deletedHabitIds || []);
  set.add(habitId);
  blob.deletedHabitIds = Array.from(set).sort();
  if (blob.habits && habitId in blob.habits) {
    delete blob.habits[habitId];
  }
  blob.updatedAt = Date.now();
}

export function restoreHabitInBlob(blob: DeviceBlob, habitId: string): void {
  blob.deletedHabitIds = (blob.deletedHabitIds || []).filter((id) => id !== habitId);
  blob.updatedAt = Date.now();
}

export function deleteDisabledHabitsFromBlob(blob: DeviceBlob): number {
  if (!blob.habits) return 0;
  let removed = 0;
  for (const [id, h] of Object.entries(blob.habits)) {
    if (h.isEnabled === false) {
      deleteHabitFromBlob(blob, id);
      removed += 1;
    }
  }
  return removed;
}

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
  if (payload.taskTags && typeof payload.taskTags === 'object') {
    if (!blob.taskTags) blob.taskTags = {};
    for (const [tid, tags] of Object.entries(payload.taskTags)) {
      if (Array.isArray(tags)) blob.taskTags[tid] = sanitizeStringArray(tags);
    }
  }
  if (payload.tagTitles) {
    if (!blob.tagTitles) blob.tagTitles = {};
    Object.assign(blob.tagTitles, sanitizeStringMap(payload.tagTitles));
  }
  if (payload.dailyGoals && typeof payload.dailyGoals === 'object') {
    if (!blob.dailyGoals) blob.dailyGoals = {};
    for (const [day, mins] of Object.entries(payload.dailyGoals)) {
      if (typeof mins === 'number' && Number.isFinite(mins) && mins > 0) {
        blob.dailyGoals[day] = Math.round(mins);
      }
    }
  }
  if (payload.recurringTitles) {
    if (!blob.recurringTitles) blob.recurringTitles = {};
    Object.assign(blob.recurringTitles, sanitizeStringMap(payload.recurringTitles));
  }
  if (payload.pendingRecurring && typeof payload.pendingRecurring === 'object') {
    if (!blob.pendingRecurring) blob.pendingRecurring = {};
    for (const [k, entry] of Object.entries(payload.pendingRecurring)) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof entry.taskId === 'string' &&
        typeof entry.repeatCfgId === 'string' &&
        typeof entry.dueDay === 'string'
      ) {
        const clean: PendingRecurringEntry = {
          taskId: entry.taskId,
          repeatCfgId: entry.repeatCfgId,
          dueDay: entry.dueDay,
          title: typeof entry.title === 'string' ? entry.title : entry.repeatCfgId,
        };
        if (!blob.pendingRecurring[k] || clean.dueDay > blob.pendingRecurring[k].dueDay) {
          blob.pendingRecurring[k] = clean;
        }
      }
    }
  }
  if (payload.planSnapshots && typeof payload.planSnapshots === 'object') {
    if (!blob.planSnapshots) blob.planSnapshots = {};
    for (const [day, ids] of Object.entries(payload.planSnapshots)) {
      if (!blob.planSnapshots[day] && Array.isArray(ids)) {
        blob.planSnapshots[day] = sanitizeStringArray(ids);
      }
    }
  }
  if (Array.isArray(payload.completions)) {
    const map = new Map<string, CompletionTuple>();
    for (const c of blob.completions || []) map.set(`${c[1]}:${c[0]}`, c);
    for (const c of payload.completions) {
      if (Array.isArray(c) && c.length >= 6) {
        const k = `${c[1]}:${c[0]}`;
        if (!map.has(k)) map.set(k, c);
      }
    }
    blob.completions = Array.from(map.values());
  }
  if (Array.isArray(payload.reschedules)) {
    const map = new Map<string, RescheduleTuple>();
    for (const r of blob.reschedules || []) map.set(`${r[1]}:${r[3]}:${r[4]}`, r);
    for (const r of payload.reschedules) {
      if (Array.isArray(r) && r.length >= 5) {
        const k = `${r[1]}:${r[3]}:${r[4]}`;
        if (!map.has(k)) map.set(k, r);
      }
    }
    blob.reschedules = Array.from(map.values());
  }
  if (Array.isArray(payload.recurringEvents)) {
    const map = new Map<string, RecurringEventTuple>();
    for (const e of blob.recurringEvents || []) map.set(`${e[0]}:${e[1]}`, e);
    for (const e of payload.recurringEvents) {
      if (!Array.isArray(e) || e.length < 3) continue;
      const k = `${e[0]}:${e[1]}`;
      const prev = map.get(k);
      if (
        !prev ||
        e[2] === RECURRING_OUTCOME.DONE ||
        (e[2] === RECURRING_OUTCOME.SKIPPED && prev[2] === RECURRING_OUTCOME.MISSED)
      ) {
        map.set(k, e);
      }
    }
    blob.recurringEvents = Array.from(map.values());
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
