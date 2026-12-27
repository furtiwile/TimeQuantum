import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, SESSION_KIND, SessionTuple } from '../src/domain/types';
import { closeActiveSession } from '../src/application/tracking/sessionLogger';
import { createEmptyDeviceBlob, sessionKey } from '../src/domain/config';
import {
  applyHabitEditToBlob,
  deleteSessionFromBlob,
  findAvailableTimeSlots,
  findDayGaps,
  mergeSessionsInBlob,
  splitSessionInBlob,
  upsertManualSession,
} from '../src/application/tracking/sessionEditor';

test('findDayGaps finds open holes between logged sessions newest first', () => {
  const base = Math.floor(new Date(2026, 11, 21, 9, 0, 0).getTime() / 1000);
  const sessions: SessionTuple[] = [
    [base, 1800, 't1', 'p1', SESSION_KIND.WORK],
    [base + 2700, 1200, 't2', 'p1', SESSION_KIND.WORK],
    [base + 5400, 900, '', '', SESSION_KIND.BREAK],
    [base + 6330, 1800, 't3', 'p2', SESSION_KIND.WORK], // only 30s gap -> ignored
  ];
  const gaps = findDayGaps(sessions, '2026-12-21', 0, 60);
  assert.equal(gaps.length, 2);
  assert.equal(gaps[0].startSec, base + 3900);
  assert.equal(gaps[0].durationSec, 1500);
  assert.equal(gaps[1].startSec, base + 1800);
  assert.equal(gaps[1].durationSec, 900);
});

test('upsertManualSession and deleteSessionFromBlob maintain tombstones and titles', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const added = upsertManualSession(blob, {
    startSec: 1766300000,
    durationSec: 1800,
    taskId: 'm1',
    title: 'Manual Focus',
    projectId: 'p1',
    projectTitle: 'Alpha',
    kind: SESSION_KIND.WORK,
  });
  const key1 = sessionKey(added);
  assert.equal(blob.sessions.length, 1);
  assert.equal(blob.taskTitles.m1, 'Manual Focus');
  assert.equal(blob.projectTitles.p1, 'Alpha');

  const edited = upsertManualSession(blob, {
    originalKey: key1,
    startSec: 1766300000,
    durationSec: 2400,
    taskId: 'm1',
    title: 'Edited Focus',
    projectId: 'p1',
    projectTitle: 'Alpha',
    kind: SESSION_KIND.WORK,
  });
  assert.deepEqual(blob.deletedSessionKeys, [key1]);
  assert.equal(blob.sessions.length, 1);
  assert.equal(edited[1], 2400);

  deleteSessionFromBlob(blob, sessionKey(edited));
  assert.equal(blob.sessions.length, 0);
  assert.equal(blob.deletedSessionKeys?.includes(sessionKey(edited)), true);
});

test('applyHabitEditToBlob updates existing habit or creates missing record', () => {
  const blob = createEmptyDeviceBlob('dev1');
  applyHabitEditToBlob(blob, {
    habitId: 'hNew',
    title: 'Read',
    dayKey: '2026-12-21',
    value: 2,
  });
  assert.equal(blob.habits?.hNew.title, 'Read');
  assert.equal(blob.habits?.hNew.countOnDay['2026-12-21'], 2);

  applyHabitEditToBlob(blob, {
    habitId: 'hNew',
    title: 'Reading',
    dayKey: '2026-12-21',
    value: -5,
  });
  assert.equal(blob.habits?.hNew.title, 'Reading');
  assert.equal(blob.habits?.hNew.countOnDay['2026-12-21'], 0);
});

test('findAvailableTimeSlots returns before-first, open gap, and after-last slots', () => {
  const s1 = Math.floor(new Date(2026, 11, 21, 10, 0, 0).getTime() / 1000);
  const s2 = Math.floor(new Date(2026, 11, 21, 12, 0, 0).getTime() / 1000);
  const nowMs = new Date(2026, 11, 21, 15, 0, 0).getTime();
  const sessions: SessionTuple[] = [
    [s1, 3600, 't1', 'p1', SESSION_KIND.WORK],
    [s2, 3600, 't2', 'p1', SESSION_KIND.WORK],
  ];
  const slots = findAvailableTimeSlots(sessions, '2026-12-21', 0, nowMs);
  assert.equal(slots.length, 3);
  assert.equal(slots[0].kind, 'after');
  assert.equal(slots[0].durationSec, 2 * 3600);
  assert.equal(slots[1].kind, 'gap');
  assert.equal(slots[1].durationSec, 3600);
  assert.equal(slots[2].kind, 'before');
  assert.equal(slots[2].durationSec, 2 * 3600);

  const emptyDay = findAvailableTimeSlots([], '2026-12-21', 0, nowMs);
  assert.equal(emptyDay.length, 1);
  assert.equal(emptyDay[0].kind, 'after');
});

test('splitSessionInBlob splits cleanly with optional gap and rejects invalid splits', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const start = 1766300000;
  const tuple = upsertManualSession(blob, {
    startSec: start,
    durationSec: 3600,
    taskId: 't1',
    title: 'Long Work',
    projectId: 'p1',
    projectTitle: 'Proj',
    kind: SESSION_KIND.WORK,
  });
  const key = sessionKey(tuple);

  assert.equal(splitSessionInBlob(blob, 'missing:key', start + 1800), false);
  assert.equal(splitSessionInBlob(blob, key, start + 30), false); // too close to start
  assert.equal(splitSessionInBlob(blob, key, start + 3570), false); // too close to end

  assert.equal(splitSessionInBlob(blob, key, start + 1800, 300), true);
  assert.equal(blob.sessions.length, 2);
  const sorted = [...blob.sessions].sort((a, b) => a[0] - b[0]);
  assert.equal(sorted[0][1], 1800);
  assert.equal(sorted[1][0], start + 2100);
  assert.equal(sorted[1][1], 1500);
});

test('mergeSessionsInBlob merges matching task/kind sessions and rejects mismatches', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const s1 = upsertManualSession(blob, {
    startSec: 1766300000,
    durationSec: 1200,
    taskId: 't1',
    title: 'Focus',
    projectId: 'p1',
    projectTitle: 'Proj',
    kind: SESSION_KIND.WORK,
  });
  const s2 = upsertManualSession(blob, {
    startSec: 1766301500,
    durationSec: 1800,
    taskId: 't1',
    title: 'Focus',
    projectId: 'p1',
    projectTitle: 'Proj',
    kind: SESSION_KIND.WORK,
  });
  const sOther = upsertManualSession(blob, {
    startSec: 1766304000,
    durationSec: 600,
    taskId: 't2',
    title: 'Other',
    projectId: 'p1',
    projectTitle: 'Proj',
    kind: SESSION_KIND.WORK,
  });

  assert.equal(mergeSessionsInBlob(blob, 'missing', sessionKey(s1)), false);
  assert.equal(mergeSessionsInBlob(blob, sessionKey(s1), sessionKey(sOther)), false);
  assert.equal(mergeSessionsInBlob(blob, sessionKey(s1), sessionKey(s2)), true);
  assert.equal(blob.sessions.length, 2);
  const merged = blob.sessions.find((s) => s[2] === 't1');
  assert.ok(merged);
  assert.equal(merged[0], 1766300000);
  assert.equal(merged[1], 3300);
});

test('findDayGaps and findAvailableTimeSlots handle large sorted and unsorted session arrays', () => {
  const dayStartMs = new Date(2026, 11, 27, 9, 0, 0).getTime();
  const baseSec = Math.floor(dayStartMs / 1000);
  const oldSec = baseSec - 30 * 86400;
  const sorted: SessionTuple[] = [];
  for (let i = 0; i < 10_000; i++) {
    sorted.push([oldSec + i * 200, 60, `t${i}`, 'p1', SESSION_KIND.WORK]);
  }
  sorted.push([baseSec, 1800, 'tToday1', 'p1', SESSION_KIND.WORK]);
  sorted.push([baseSec + 3600, 1800, 'tToday2', 'p1', SESSION_KIND.WORK]);

  const gapsSorted = findDayGaps(sorted, '2026-12-27', 0, 300);
  assert.equal(gapsSorted.length, 1);
  assert.equal(gapsSorted[0].startSec, baseSec + 1800);
  assert.equal(gapsSorted[0].durationSec, 1800);

  const slotsSorted = findAvailableTimeSlots(sorted, '2026-12-27', 0, dayStartMs + 7200 * 1000, 300);
  assert.ok(slotsSorted.some((s) => s.kind === 'gap' && s.startSec === baseSec + 1800));

  // Unsorted fallback produces the same gap result
  const unsorted = [
    sorted[sorted.length - 1],
    sorted[0],
    sorted[sorted.length - 2],
  ];
  const gapsUnsorted = findDayGaps(unsorted, '2026-12-27', 0, 300);
  assert.equal(gapsUnsorted.length, 1);
  assert.equal(gapsUnsorted[0].startSec, baseSec + 1800);
});

test('upsertManualSession and closeActiveSession keep blob.sessions sorted when inserting older entries', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const t0 = Math.floor(new Date(2026, 11, 27, 10, 0).getTime() / 1000);
  upsertManualSession(blob, {
    startSec: t0 + 3600,
    durationSec: 600,
    taskId: 'tLate',
    title: 'Late',
    projectId: 'p1',
    projectTitle: 'Proj',
    kind: SESSION_KIND.WORK,
  });
  // Insert older session manually
  upsertManualSession(blob, {
    startSec: t0,
    durationSec: 600,
    taskId: 'tEarly',
    title: 'Early',
    projectId: 'p1',
    projectTitle: 'Proj',
    kind: SESSION_KIND.WORK,
  });
  assert.deepEqual(blob.sessions.map((s) => s[0]), [t0, t0 + 3600]);

  // closeActiveSession with an older startMs also keeps blob.sessions sorted
  blob.activeSession = {
    taskId: 'tMid',
    taskTitle: 'Mid',
    projectId: 'p1',
    projectTitle: 'Proj',
    startMs: (t0 + 1800) * 1000,
    startTimeSpentMs: 0,
    lastHeartbeatMs: (t0 + 2400) * 1000,
    dayKey: '2026-12-27',
  };
  closeActiveSession(blob, (t0 + 2400) * 1000, null, DEFAULT_CONFIG);
  assert.deepEqual(blob.sessions.map((s) => s[0]), [t0, t0 + 1800, t0 + 3600]);
});
