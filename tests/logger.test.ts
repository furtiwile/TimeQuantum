import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG } from '../src/types';
import { createEmptyDeviceBlob } from '../src/storage';
import {
  WATCHED_BREAK_ACTIONS,
  closeActiveSession,
  createLoggerState,
  handleCurrentTaskChange,
  handleWatchedAction,
  recoverOrphanedSession,
  touchHeartbeat,
} from '../src/logger';

const baseCtx = {
  config: { ...DEFAULT_CONFIG, minSessionSeconds: 30, maxBreakGapMinutes: 90 },
  startOfNextDayDiffMs: 0,
  projectTitles: { p1: 'Alpha', p2: 'Beta' },
};

test('records work session on start and pause', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const state = createLoggerState();
  const t0 = new Date(2026, 11, 21, 9, 0, 0).getTime();
  const t1 = t0 + 45 * 60 * 1000;

  handleCurrentTaskChange(blob, state, null, { id: 'task1', title: 'Write spec', projectId: 'p1', timeSpent: 0 }, t0, baseCtx);
  assert.ok(blob.activeSession);

  handleCurrentTaskChange(blob, state, { id: 'task1', title: 'Write spec', projectId: 'p1', timeSpent: 45 * 60 * 1000 }, null, t1, baseCtx);
  assert.equal(blob.activeSession, null);
  assert.equal(blob.sessions.length, 1);
  assert.deepEqual(blob.sessions[0], [Math.floor(t0 / 1000), 2700, 'task1', 'p1', 0]);
  assert.equal(blob.taskTitles.task1, 'Write spec');
  assert.equal(blob.projectTitles.p1, 'Alpha');
});

test('clamps discarded idle time using total task.timeSpent across midnight', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const state = createLoggerState();
  const t0 = new Date(2026, 11, 21, 23, 30, 0).getTime();
  const t1 = t0 + 120 * 60 * 1000;

  handleCurrentTaskChange(
    blob,
    state,
    null,
    { id: 't1', title: 'Late task', projectId: 'p1', timeSpent: 600_000 },
    t0,
    baseCtx,
  );

  handleCurrentTaskChange(
    blob,
    state,
    { id: 't1', title: 'Late task', projectId: 'p1', timeSpent: 600_000 + 20 * 60 * 1000 },
    null,
    t1,
    baseCtx,
  );

  assert.equal(blob.sessions.length, 2);
  assert.equal(blob.sessions[0][1], 1200);
  assert.equal(blob.sessions[0][4], 0);
  assert.equal(blob.sessions[1][1], 6000);
  assert.equal(blob.sessions[1][4], 2);
});

test('ignores micro-clicks shorter than minSessionSeconds', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const state = createLoggerState();
  const t0 = new Date(2026, 11, 21, 10, 0, 0).getTime();

  handleCurrentTaskChange(blob, state, null, { id: 't1', title: 'Oops', projectId: 'p1', timeSpent: 0 }, t0, baseCtx);
  handleCurrentTaskChange(blob, state, { id: 't1', title: 'Oops', projectId: 'p1', timeSpent: 10_000 }, null, t0 + 10_000, baseCtx);

  assert.equal(blob.sessions.length, 0);
});

test('closes active session cleanly with edge cases (no session, zero duration, no closedTask)', () => {
  const blob = createEmptyDeviceBlob('dev1');
  assert.deepEqual(closeActiveSession(blob, Date.now(), null, baseCtx.config), []);

  const t0 = new Date(2026, 11, 21, 10, 0, 0).getTime();
  handleCurrentTaskChange(blob, createLoggerState(), null, { id: 't1' }, t0, baseCtx);
  assert.deepEqual(closeActiveSession(blob, t0, null, baseCtx.config), []);

  handleCurrentTaskChange(blob, createLoggerState(), null, { id: 't1' }, t0, baseCtx);
  const emitted = closeActiveSession(blob, t0 + 120_000, null, baseCtx.config);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0][1], 120);
});

test('refreshes heartbeat when CURRENT_TASK_CHANGE repeats the same task', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const state = createLoggerState();
  const t0 = new Date(2026, 11, 21, 9, 0, 0).getTime();

  handleCurrentTaskChange(blob, state, null, { id: 't1', title: 'Focus', projectId: 'p1', timeSpent: 0 }, t0, baseCtx);
  const res = handleCurrentTaskChange(
    blob,
    state,
    { id: 't1', title: 'Focus', projectId: 'p1', timeSpent: 60_000 },
    { id: 't1', title: 'Focus', projectId: 'p1', timeSpent: 60_000 },
    t0 + 60_000,
    baseCtx,
  );
  assert.equal(res.dirty, false);
  assert.equal(res.emitted.length, 0);
  assert.equal(blob.activeSession?.lastHeartbeatMs, t0 + 60_000);
});

test('closes open explicit break automatically when a new task starts', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const state = createLoggerState();
  const t0 = new Date(2026, 11, 21, 11, 0, 0).getTime();

  handleWatchedAction(blob, state, '[TakeABreak] Start Break', t0, baseCtx.config);
  const res = handleCurrentTaskChange(
    blob,
    state,
    null,
    { id: 't2', title: 'Back to work', projectId: 'p2', timeSpent: 0 },
    t0 + 8 * 60 * 1000,
    baseCtx,
  );
  assert.equal(res.dirty, true);
  assert.equal(res.emitted.length, 1);
  assert.equal(res.emitted[0][4], 1);
  assert.equal(res.emitted[0][1], 480);
  assert.equal(state.activeBreak, null);
});

test('ignores unwatched actions quickly and handles explicit break actions safely', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const state = createLoggerState();
  const t0 = new Date(2026, 11, 21, 11, 0, 0).getTime();

  assert.equal(WATCHED_BREAK_ACTIONS.has('[Task] Update'), false);
  assert.equal(handleWatchedAction(blob, state, '[Task] Update', t0, baseCtx.config).dirty, false);

  // Ending break when none is active is a no-op
  assert.equal(handleWatchedAction(blob, state, '[TakeABreak] End Break', t0, baseCtx.config).dirty, false);

  // Duplicate start keeps original timestamp
  handleWatchedAction(blob, state, '[Pomodoro] Finish Pomodoro Session', t0, baseCtx.config);
  handleWatchedAction(blob, state, '[TakeABreak] Start Break', t0 + 10_000, baseCtx.config);
  assert.equal(state.activeBreak?.startMs, t0);

  // Too-short break is ignored
  const tooShort = handleWatchedAction(blob, state, '[TakeABreak] End Break', t0 + 5_000, baseCtx.config);
  assert.equal(tooShort.dirty, false);

  // Normal explicit break is recorded
  handleWatchedAction(blob, state, '[TakeABreak] Start Break', t0, baseCtx.config);
  const ended = handleWatchedAction(blob, state, '[Pomodoro] Start Pomodoro', t0 + 10 * 60 * 1000, baseCtx.config);
  assert.equal(ended.dirty, true);
  assert.equal(blob.sessions.length, 1);
  assert.equal(blob.sessions[0][4], 1);
  assert.equal(blob.sessions[0][1], 600);

  // Neutral watched action returns dirty: false
  assert.equal(handleWatchedAction(blob, state, '[Idle] Trigger Idle', t0, baseCtx.config).dirty, false);
});

test('recovers orphaned active session and handles empty heartbeat/recovery', () => {
  const blob = createEmptyDeviceBlob('dev1');
  assert.equal(touchHeartbeat(blob, Date.now()), false);
  assert.equal(recoverOrphanedSession(blob, {}, baseCtx.config), false);

  const state = createLoggerState();
  const t0 = new Date(2026, 11, 21, 14, 0, 0).getTime();

  handleCurrentTaskChange(blob, state, null, { id: 't1', title: 'Crash test', projectId: 'p1', timeSpent: 0 }, t0, baseCtx);
  assert.equal(touchHeartbeat(blob, t0 + 15 * 60 * 1000), true);

  const recovered = recoverOrphanedSession(
    blob,
    { t1: { id: 't1', title: 'Crash test', projectId: 'p1', timeSpent: 15 * 60 * 1000 } },
    baseCtx.config,
  );
  assert.equal(recovered, true);
  assert.equal(blob.activeSession, null);
  assert.equal(blob.sessions.length, 1);
  assert.equal(blob.sessions[0][1], 900);
});
