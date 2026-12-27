import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, SESSION_KIND } from '../src/domain/types';
import { createEmptyDeviceBlob } from '../src/domain/config';
import {
  WATCHED_BREAK_ACTIONS,
  closeActiveSession,
  createLoggerState,
  handleCurrentTaskChange,
  handleWatchedAction,
  recoverOrphanedSession,
  touchHeartbeat,
} from '../src/application/tracking/sessionLogger';

const baseCtx = {
  config: { ...DEFAULT_CONFIG, minSessionSeconds: 30, maxBreakGapMinutes: 90 },
  startOfNextDayDiffMs: 0,
  projectTitles: { p1: 'Alpha', p2: 'Beta' },
};

test('records work session on start and pause', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const state = createLoggerState();
  const t0 = new Date(2026, 11, 21, 9, 0, 0).getTime();

  handleCurrentTaskChange(blob, state, null, { id: 'task1', title: 'Write spec', projectId: 'p1', timeSpent: 0 }, t0, baseCtx);
  assert.ok(blob.activeSession);

  handleCurrentTaskChange(blob, state, { id: 'task1', title: 'Write spec', projectId: 'p1', timeSpent: 45 * 60 * 1000 }, null, t0 + 45 * 60 * 1000, baseCtx);
  assert.equal(blob.activeSession, null);
  assert.equal(blob.sessions.length, 1);
  assert.deepEqual(blob.sessions[0], [Math.floor(t0 / 1000), 2700, 'task1', 'p1', 0]);
});

test('clamps discarded idle time using total task.timeSpent across midnight', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const state = createLoggerState();
  const t0 = new Date(2026, 11, 21, 23, 30, 0).getTime();

  handleCurrentTaskChange(blob, state, null, { id: 't1', title: 'Late task', projectId: 'p1', timeSpent: 600_000 }, t0, baseCtx);
  handleCurrentTaskChange(blob, state, { id: 't1', title: 'Late task', projectId: 'p1', timeSpent: 600_000 + 20 * 60 * 1000 }, null, t0 + 120 * 60 * 1000, baseCtx);

  assert.equal(blob.sessions.length, 2);
  assert.equal(blob.sessions[0][1], 1200);
  assert.equal(blob.sessions[1][1], 6000);
  assert.equal(blob.sessions[1][4], 2);
});

test('ignores micro-clicks and handles edge closes cleanly', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const state = createLoggerState();
  const t0 = new Date(2026, 11, 21, 10, 0, 0).getTime();

  assert.deepEqual(closeActiveSession(blob, t0, null, baseCtx.config), []);
  handleCurrentTaskChange(blob, state, null, { id: 't1' }, t0, baseCtx);
  assert.deepEqual(closeActiveSession(blob, t0, null, baseCtx.config), []);

  handleCurrentTaskChange(blob, state, null, { id: 't1', title: 'Oops', projectId: 'p1', timeSpent: 0 }, t0, baseCtx);
  handleCurrentTaskChange(blob, state, { id: 't1', title: 'Oops', projectId: 'p1', timeSpent: 10_000 }, null, t0 + 10_000, baseCtx);
  assert.equal(blob.sessions.length, 0);

  handleCurrentTaskChange(blob, state, null, { id: 't1' }, t0, baseCtx);
  assert.equal(closeActiveSession(blob, t0 + 120_000, null, baseCtx.config)[0][1], 120);
});

test('refreshes heartbeat on repeat task and closes explicit break on start', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const state = createLoggerState();
  const t0 = new Date(2026, 11, 21, 9, 0, 0).getTime();

  handleCurrentTaskChange(blob, state, null, { id: 't1', title: 'Focus', projectId: 'p1', timeSpent: 0 }, t0, baseCtx);
  const repeat = handleCurrentTaskChange(blob, state, { id: 't1' }, { id: 't1' }, t0 + 60_000, baseCtx);
  assert.equal(repeat.dirty, false);
  assert.equal(blob.activeSession?.lastHeartbeatMs, t0 + 60_000);

  handleWatchedAction(blob, state, '[TakeABreak] Start Break', t0 + 120_000, baseCtx.config);
  const next = handleCurrentTaskChange(blob, state, { id: 't1' }, { id: 't2', title: 'Next', projectId: 'p2', timeSpent: 0 }, t0 + 600_000, baseCtx);
  assert.equal(next.dirty, true);
  assert.ok(next.emitted.some((e) => e[4] === 1 && e[1] === 480));
});

test('ignores unwatched actions and records explicit break actions safely', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const state = createLoggerState();
  const t0 = new Date(2026, 11, 21, 11, 0, 0).getTime();

  assert.equal(WATCHED_BREAK_ACTIONS.has('[Task] Update'), false);
  assert.equal(handleWatchedAction(blob, state, '[Task] Update', t0, baseCtx.config).dirty, false);
  assert.equal(handleWatchedAction(blob, state, '[TakeABreak] End Break', t0, baseCtx.config).dirty, false);

  handleWatchedAction(blob, state, '[Pomodoro] Finish Pomodoro Session', t0, baseCtx.config);
  handleWatchedAction(blob, state, '[TakeABreak] Start Break', t0 + 10_000, baseCtx.config);
  assert.equal(state.activeBreak?.startMs, t0);
  assert.equal(handleWatchedAction(blob, state, '[TakeABreak] End Break', t0 + 5_000, baseCtx.config).dirty, false);

  handleWatchedAction(blob, state, '[TakeABreak] Start Break', t0, baseCtx.config);
  assert.equal(handleWatchedAction(blob, state, '[Pomodoro] Start Pomodoro', t0 + 600_000, baseCtx.config).dirty, true);
  assert.equal(handleWatchedAction(blob, state, '[Idle] Trigger Idle', t0, baseCtx.config).dirty, false);
  assert.equal(state.activeBreak?.startMs, t0);
  // Idle Reset flushes activeBreak recorded by Trigger Idle
  assert.equal(handleWatchedAction(blob, state, '[Idle] Reset', t0 + 300_000, baseCtx.config).dirty, true);
  assert.equal(state.activeBreak, null);
  assert.ok(blob.sessions.some((s) => s[4] === SESSION_KIND.BREAK && s[1] === 300));

  // Pause Pomodoro also opens activeBreak when none is running
  const paused = createLoggerState();
  assert.equal(handleWatchedAction(blob, paused, '[Pomodoro] Pause Pomodoro', t0 + 1000, baseCtx.config).dirty, false);
  assert.equal(paused.activeBreak?.startMs, t0 + 1000);
  assert.equal(handleWatchedAction(blob, paused, '[Idle] Reset', t0 + 121_000, baseCtx.config).dirty, true);
  assert.equal(paused.activeBreak, null);
});

test('recovers orphaned active session and handles empty heartbeat/recovery', () => {
  const blob = createEmptyDeviceBlob('dev1');
  assert.equal(touchHeartbeat(blob, Date.now()), false);
  assert.equal(recoverOrphanedSession(blob, {}, baseCtx.config), false);

  const t0 = new Date(2026, 11, 21, 14, 0, 0).getTime();
  handleCurrentTaskChange(blob, createLoggerState(), null, { id: 't1', title: 'Crash test', projectId: 'p1', timeSpent: 0 }, t0, baseCtx);
  assert.equal(touchHeartbeat(blob, t0 + 900_000), true);
  assert.equal(recoverOrphanedSession(blob, { t1: { id: 't1', timeSpent: 900_000 } }, baseCtx.config), true);
  assert.equal(blob.sessions[0][1], 900);
});

test('closeActiveSession ignores closedTask.timeSpent when task ID does not match active session', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const startMs = Date.UTC(2026, 11, 27, 9, 0, 0);
  blob.activeSession = {
    taskId: 'tActive',
    taskTitle: 'Active',
    projectId: 'p1',
    projectTitle: 'Proj',
    startMs,
    startTimeSpentMs: 1_800_000,
    lastHeartbeatMs: startMs + 600_000,
    dayKey: '2026-12-27',
  };
  const emitted = closeActiveSession(blob, startMs + 1_200_000, { id: 'otherTask', timeSpent: 0 }, DEFAULT_CONFIG);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0][1], 1200);
  assert.equal(emitted[0][4], SESSION_KIND.WORK);
});
