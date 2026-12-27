import { DeviceBlob, SESSION_IDX, SESSION_KIND, SessionKind, SessionTuple } from '../../domain/types';
import { sessionKey } from '../../domain/config';
import { formatDayKey, parseDayKey } from '../../domain/time';
import { rangeTimeBoundsSec, sliceSessionsByTimeRange } from '../analytics/indexing';
import { insertSessionSorted } from './sessionLogger';

export interface DayGap {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface AvailableSlot extends DayGap {
  kind: 'before' | 'gap' | 'after';
}

export interface UpsertSessionInput {
  originalKey?: string;
  startSec: number;
  durationSec: number;
  taskId: string;
  title: string;
  projectId: string;
  projectTitle: string;
  kind: SessionKind;
}

export interface EditHabitInput {
  habitId: string;
  title?: string;
  dayKey: string;
  value: number;
}

function getSessionsOnDay(
  sessions: SessionTuple[],
  dayKey: string,
  startOfNextDayDiffMs: number,
): SessionTuple[] {
  const [minSec, maxSec] = rangeTimeBoundsSec([dayKey], startOfNextDayDiffMs);
  return sliceSessionsByTimeRange(sessions, minSec, maxSec)
    .filter(
      (s) =>
        (s[SESSION_IDX.KIND] === SESSION_KIND.WORK || s[SESSION_IDX.KIND] === SESSION_KIND.BREAK) &&
        formatDayKey(s[SESSION_IDX.START_SEC] * 1000, startOfNextDayDiffMs) === dayKey,
    )
    .sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);
}

/** Finds all open time gaps between logged work/break sessions on `dayKey`, newest first. */
export function findDayGaps(
  sessions: SessionTuple[],
  dayKey: string,
  startOfNextDayDiffMs = 0,
  minGapSec = 60,
): DayGap[] {
  const onDay = getSessionsOnDay(sessions, dayKey, startOfNextDayDiffMs);

  const gaps: DayGap[] = [];
  let cursorEnd = 0;

  for (let i = 0; i < onDay.length; i++) {
    const start = onDay[i][SESSION_IDX.START_SEC];
    const end = start + onDay[i][SESSION_IDX.DURATION_SEC];
    if (i === 0) {
      cursorEnd = end;
      continue;
    }
    const gapSec = start - cursorEnd;
    if (gapSec >= minGapSec) {
      gaps.push({ startSec: cursorEnd, endSec: start, durationSec: gapSec });
    }
    if (end > cursorEnd) cursorEnd = end;
  }

  return gaps.sort((a, b) => b.startSec - a.startSec);
}

/** Returns all available time slots on `dayKey` (before first session, open gaps, and after last session), newest first. */
export function findAvailableTimeSlots(
  sessions: SessionTuple[],
  dayKey: string,
  startOfNextDayDiffMs = 0,
  nowMs = Date.now(),
  minSlotSec = 300,
): AvailableSlot[] {
  const dayStart = parseDayKey(dayKey);
  const dayStartSec = Math.floor(dayStart.getTime() / 1000);
  const workDayStartSec = dayStartSec + 8 * 3600;
  const dayEndSec = dayStartSec + 24 * 3600;
  const todayStr = formatDayKey(nowMs, startOfNextDayDiffMs);
  const upperBoundSec = dayKey === todayStr ? Math.min(dayEndSec, Math.floor(nowMs / 1000)) : dayEndSec;

  const onDay = getSessionsOnDay(sessions, dayKey, startOfNextDayDiffMs);

  const slots: AvailableSlot[] = [];
  if (onDay.length === 0) {
    if (upperBoundSec - workDayStartSec >= minSlotSec) {
      slots.push({ startSec: workDayStartSec, endSec: upperBoundSec, durationSec: upperBoundSec - workDayStartSec, kind: 'after' });
    }
    return slots;
  }

  const firstStart = onDay[0][SESSION_IDX.START_SEC];
  if (firstStart - workDayStartSec >= minSlotSec) {
    slots.push({ startSec: workDayStartSec, endSec: firstStart, durationSec: firstStart - workDayStartSec, kind: 'before' });
  }

  let cursorEnd = onDay[0][SESSION_IDX.START_SEC] + onDay[0][SESSION_IDX.DURATION_SEC];
  for (let i = 1; i < onDay.length; i++) {
    const start = onDay[i][SESSION_IDX.START_SEC];
    const end = start + onDay[i][SESSION_IDX.DURATION_SEC];
    if (start - cursorEnd >= minSlotSec) {
      slots.push({ startSec: cursorEnd, endSec: start, durationSec: start - cursorEnd, kind: 'gap' });
    }
    if (end > cursorEnd) cursorEnd = end;
  }

  if (upperBoundSec - cursorEnd >= minSlotSec) {
    slots.push({ startSec: cursorEnd, endSec: upperBoundSec, durationSec: upperBoundSec - cursorEnd, kind: 'after' });
  }

  return slots.sort((a, b) => b.startSec - a.startSec);
}

export type SessionBlobTarget = Pick<
  DeviceBlob,
  'sessions' | 'taskTitles' | 'projectTitles' | 'deletedSessionKeys' | 'updatedAt'
>;

export function deleteSessionFromBlob(
  blob: Pick<DeviceBlob, 'sessions' | 'deletedSessionKeys' | 'updatedAt'>,
  key: string,
): void {
  const set = new Set(blob.deletedSessionKeys || []);
  set.add(key);
  blob.deletedSessionKeys = Array.from(set).sort();
  blob.sessions = blob.sessions.filter((s) => sessionKey(s) !== key);
  blob.updatedAt = Date.now();
}

/** Splits an existing session at splitAtSec into two clean sessions (optionally separated by gapSec). */
export function splitSessionInBlob(
  blob: SessionBlobTarget,
  key: string,
  splitAtSec: number,
  gapSec = 0,
  sourceSessions?: SessionTuple[],
): boolean {
  const target =
    blob.sessions.find((s) => sessionKey(s) === key) ||
    sourceSessions?.find((s) => sessionKey(s) === key);
  if (!target) return false;
  const [startSec, durSec, taskId, projectId, kind] = target;
  const endSec = startSec + durSec;
  const safeSplit = Math.round(splitAtSec);
  const safeGap = Math.max(0, Math.round(gapSec));
  if (safeSplit <= startSec + 60 || safeSplit + safeGap >= endSec - 60) return false;

  deleteSessionFromBlob(blob, key);
  upsertManualSession(blob, {
    startSec,
    durationSec: safeSplit - startSec,
    taskId,
    title: blob.taskTitles[taskId] || '',
    projectId,
    projectTitle: blob.projectTitles[projectId] || '',
    kind,
  });
  upsertManualSession(blob, {
    startSec: safeSplit + safeGap,
    durationSec: endSec - (safeSplit + safeGap),
    taskId,
    title: blob.taskTitles[taskId] || '',
    projectId,
    projectTitle: blob.projectTitles[projectId] || '',
    kind,
  });
  return true;
}

/** Merges two adjacent sessions sharing taskId and kind into one continuous session. */
export function mergeSessionsInBlob(
  blob: SessionBlobTarget,
  keyA: string,
  keyB: string,
  sourceSessions?: SessionTuple[],
): boolean {
  const findTuple = (key: string) =>
    blob.sessions.find((s) => sessionKey(s) === key) ||
    sourceSessions?.find((s) => sessionKey(s) === key);
  const a = findTuple(keyA);
  const b = findTuple(keyB);
  if (!a || !b) return false;
  if (a[SESSION_IDX.KIND] !== b[SESSION_IDX.KIND] || a[SESSION_IDX.TASK_ID] !== b[SESSION_IDX.TASK_ID]) {
    return false;
  }
  const startSec = Math.min(a[SESSION_IDX.START_SEC], b[SESSION_IDX.START_SEC]);
  const endSec = Math.max(
    a[SESSION_IDX.START_SEC] + a[SESSION_IDX.DURATION_SEC],
    b[SESSION_IDX.START_SEC] + b[SESSION_IDX.DURATION_SEC],
  );
  const taskId = a[SESSION_IDX.TASK_ID];
  const projectId = a[SESSION_IDX.PROJECT_ID] || b[SESSION_IDX.PROJECT_ID];
  deleteSessionFromBlob(blob, keyA);
  deleteSessionFromBlob(blob, keyB);
  upsertManualSession(blob, {
    startSec,
    durationSec: endSec - startSec,
    taskId,
    title: blob.taskTitles[taskId] || '',
    projectId,
    projectTitle: blob.projectTitles[projectId] || '',
    kind: a[SESSION_IDX.KIND],
  });
  return true;
}

export function upsertManualSession(blob: SessionBlobTarget, input: UpsertSessionInput): SessionTuple {
  if (input.originalKey) {
    deleteSessionFromBlob(blob, input.originalKey);
  }
  const safeStart = Math.max(0, Math.round(input.startSec));
  const safeDur = Math.max(1, Math.round(input.durationSec));
  const taskId = input.kind === SESSION_KIND.BREAK ? '' : input.taskId;
  const projectId = input.kind === SESSION_KIND.BREAK ? '' : input.projectId;
  const tuple: SessionTuple = [safeStart, safeDur, taskId, projectId, input.kind];
  const newKey = sessionKey(tuple);

  // If re-adding a previously tombstoned key, clear its tombstone.
  if (blob.deletedSessionKeys?.includes(newKey)) {
    blob.deletedSessionKeys = blob.deletedSessionKeys.filter((k) => k !== newKey);
  }

  blob.sessions = blob.sessions.filter((s) => sessionKey(s) !== newKey);
  insertSessionSorted(blob.sessions, tuple);
  if (taskId && input.title) blob.taskTitles[taskId] = input.title;
  if (projectId && input.projectTitle) blob.projectTitles[projectId] = input.projectTitle;
  blob.updatedAt = Date.now();
  return tuple;
}

export function applyHabitEditToBlob(
  blob: Pick<DeviceBlob, 'habits' | 'updatedAt'>,
  input: EditHabitInput,
): void {
  if (!blob.habits) blob.habits = {};
  const existing = blob.habits[input.habitId];
  const safeVal = Math.max(0, Number.isFinite(input.value) ? input.value : 0);
  if (existing) {
    if (typeof input.title === 'string' && input.title.trim()) {
      existing.title = input.title.trim();
    }
    existing.countOnDay[input.dayKey] = safeVal;
  } else {
    blob.habits[input.habitId] = {
      id: input.habitId,
      title: input.title?.trim() || input.habitId,
      type: 'ClickCounter',
      isEnabled: true,
      countOnDay: { [input.dayKey]: safeVal },
    };
  }
  blob.updatedAt = Date.now();
}
