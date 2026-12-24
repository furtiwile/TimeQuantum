import assert from 'node:assert/strict';
import test from 'node:test';
import { SESSION_KIND, SessionTuple } from '../src/domain/types';
import { createEmptyDeviceBlob, sessionKey } from '../src/domain/config';
import {
  applyHabitEditToBlob,
  deleteSessionFromBlob,
  findAvailableTimeSlots,
  findDayGaps,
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
