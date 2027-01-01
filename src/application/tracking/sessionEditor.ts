import { DeviceBlob, SESSION_IDX, SESSION_KIND, SessionKind, SessionTuple } from '../../domain/types';
import { sessionKey } from '../../domain/config';
import { addDays, formatDayKey, parseDayKey } from '../../domain/time';
import { findSortedRangeBounds, rangeTimeBoundsSec, sliceSessionsByTimeRange } from '../analytics/indexing';
import { insertSessionSorted } from './sessionLogger';

export interface SessionSourceTitles {
  taskTitles?: Record<string, string>;
  projectTitles?: Record<string, string>;
}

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

function parseSessionKeyStartSec(key: string): number | null {
  const colon = key.indexOf(':');
  if (colon <= 0) return null;
  const sec = Number(key.slice(0, colon));
  return Number.isFinite(sec) ? sec : null;
}

function findSessionByKey(sessions: SessionTuple[], key: string): SessionTuple | undefined {
  const sec = parseSessionKeyStartSec(key);
  if (sec !== null) {
    const bounds = findSortedRangeBounds(sessions, sec, sec);
    if (bounds) {
      for (let i = bounds[0]; i < bounds[1]; i++) {
        if (sessionKey(sessions[i]) === key) return sessions[i];
      }
      return undefined;
    }
  }
  return sessions.find((s) => sessionKey(s) === key);
}

function removeSessionByKey(sessions: SessionTuple[], key: string): void {
  const sec = parseSessionKeyStartSec(key);
  if (sec !== null) {
    const bounds = findSortedRangeBounds(sessions, sec, sec);
    if (bounds) {
      for (let i = bounds[1] - 1; i >= bounds[0]; i--) {
        if (sessionKey(sessions[i]) === key) sessions.splice(i, 1);
      }
      return;
    }
  }
  for (let i = sessions.length - 1; i >= 0; i--) {
    if (sessionKey(sessions[i]) === key) sessions.splice(i, 1);
  }
}

function logicalDayBoundsSec(dayKey: string, startOfNextDayDiffMs: number): [number, number] {
  const startSec = Math.floor((parseDayKey(dayKey).getTime() + startOfNextDayDiffMs) / 1000);
  const endSec = Math.floor((parseDayKey(addDays(dayKey, 1)).getTime() + startOfNextDayDiffMs) / 1000);
  return [startSec, endSec];
}

function getSessionsOnDay(
  sessions: SessionTuple[],
  dayKey: string,
  startOfNextDayDiffMs: number,
): SessionTuple[] {
  const [dayStartSec, dayEndSec] = logicalDayBoundsSec(dayKey, startOfNextDayDiffMs);
  const [minSec, maxSec] = rangeTimeBoundsSec([addDays(dayKey, -1), dayKey], startOfNextDayDiffMs);
  return sliceSessionsByTimeRange(sessions, minSec, maxSec)
    .filter((s) => {
      const kind = s[SESSION_IDX.KIND];
      if (kind !== SESSION_KIND.WORK && kind !== SESSION_KIND.BREAK) return false;
      const startSec = s[SESSION_IDX.START_SEC];
      const endSec = startSec + s[SESSION_IDX.DURATION_SEC];
      return endSec > dayStartSec && startSec < dayEndSec;
    })
    .sort((a, b) => a[SESSION_IDX.START_SEC] - b[SESSION_IDX.START_SEC]);
}

/** Finds all open time gaps between logged work/break sessions on `dayKey`, newest first. */
export function findDayGaps(
  sessions: SessionTuple[],
  dayKey: string,
  startOfNextDayDiffMs = 0,
  minGapSec = 60,
): DayGap[] {
  const [dayStartSec, dayEndSec] = logicalDayBoundsSec(dayKey, startOfNextDayDiffMs);
  const onDay = getSessionsOnDay(sessions, dayKey, startOfNextDayDiffMs);

  const gaps: DayGap[] = [];
  let cursorEnd = 0;

  for (let i = 0; i < onDay.length; i++) {
    const start = Math.max(dayStartSec, onDay[i][SESSION_IDX.START_SEC]);
    const end = Math.min(dayEndSec, onDay[i][SESSION_IDX.START_SEC] + onDay[i][SESSION_IDX.DURATION_SEC]);
    if (end <= start) continue;
    if (cursorEnd === 0) {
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
  const [dayStartSec, dayEndSec] = logicalDayBoundsSec(dayKey, startOfNextDayDiffMs);
  const calendarEightAmSec = Math.floor((parseDayKey(dayKey).getTime() + 8 * 3600_000) / 1000);
  const workDayStartSec = Math.max(dayStartSec, Math.min(dayEndSec, calendarEightAmSec));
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

  const firstStart = Math.max(dayStartSec, onDay[0][SESSION_IDX.START_SEC]);
  if (firstStart - workDayStartSec >= minSlotSec) {
    slots.push({ startSec: workDayStartSec, endSec: firstStart, durationSec: firstStart - workDayStartSec, kind: 'before' });
  }

  let cursorEnd = Math.min(dayEndSec, onDay[0][SESSION_IDX.START_SEC] + onDay[0][SESSION_IDX.DURATION_SEC]);
  for (let i = 1; i < onDay.length; i++) {
    const start = Math.max(dayStartSec, onDay[i][SESSION_IDX.START_SEC]);
    const end = Math.min(dayEndSec, onDay[i][SESSION_IDX.START_SEC] + onDay[i][SESSION_IDX.DURATION_SEC]);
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
  removeSessionByKey(blob.sessions, key);
  blob.updatedAt = Date.now();
}

/** Splits an existing session at splitAtSec into two clean sessions (optionally separated by gapSec). */
export function splitSessionInBlob(
  blob: SessionBlobTarget,
  key: string,
  splitAtSec: number,
  gapSec = 0,
  sourceSessions?: SessionTuple[],
  sourceTitles?: SessionSourceTitles,
): boolean {
  const target =
    findSessionByKey(blob.sessions, key) ||
    (sourceSessions ? findSessionByKey(sourceSessions, key) : undefined);
  if (!target) return false;
  const [startSec, durSec, taskId, projectId, kind] = target;
  const endSec = startSec + durSec;
  const safeSplit = Math.round(splitAtSec);
  const safeGap = Math.max(0, Math.round(gapSec));
  if (safeSplit <= startSec + 60 || safeSplit + safeGap >= endSec - 60) return false;

  const taskTitle = blob.taskTitles[taskId] || sourceTitles?.taskTitles?.[taskId] || '';
  const projectTitle = blob.projectTitles[projectId] || sourceTitles?.projectTitles?.[projectId] || '';

  deleteSessionFromBlob(blob, key);
  upsertManualSession(blob, {
    startSec,
    durationSec: safeSplit - startSec,
    taskId,
    title: taskTitle,
    projectId,
    projectTitle,
    kind,
  });
  upsertManualSession(blob, {
    startSec: safeSplit + safeGap,
    durationSec: endSec - (safeSplit + safeGap),
    taskId,
    title: taskTitle,
    projectId,
    projectTitle,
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
  sourceTitles?: SessionSourceTitles,
): boolean {
  const findTuple = (key: string) =>
    findSessionByKey(blob.sessions, key) ||
    (sourceSessions ? findSessionByKey(sourceSessions, key) : undefined);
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
  const taskTitle = blob.taskTitles[taskId] || sourceTitles?.taskTitles?.[taskId] || '';
  const projectTitle = blob.projectTitles[projectId] || sourceTitles?.projectTitles?.[projectId] || '';
  deleteSessionFromBlob(blob, keyA);
  deleteSessionFromBlob(blob, keyB);
  upsertManualSession(blob, {
    startSec,
    durationSec: endSec - startSec,
    taskId,
    title: taskTitle,
    projectId,
    projectTitle,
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

  removeSessionByKey(blob.sessions, newKey);
  insertSessionSorted(blob.sessions, tuple);
  if (taskId && input.title) blob.taskTitles[taskId] = input.title;
  if (projectId && input.projectTitle) blob.projectTitles[projectId] = input.projectTitle;
  blob.updatedAt = Date.now();
  return tuple;
}

export function applyHabitEditToBlob(
  blob: Pick<DeviceBlob, 'habits' | 'habitEditUpdatedAt' | 'updatedAt'>,
  input: EditHabitInput,
): void {
  const nowMs = Date.now();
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
  if (!blob.habitEditUpdatedAt) blob.habitEditUpdatedAt = {};
  if (!blob.habitEditUpdatedAt[input.habitId]) blob.habitEditUpdatedAt[input.habitId] = {};
  blob.habitEditUpdatedAt[input.habitId][input.dayKey] = nowMs;
  blob.updatedAt = nowMs;
}
