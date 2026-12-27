import assert from 'node:assert/strict';
import test from 'node:test';
import { createEmptyDeviceBlob } from '../src/domain/config';
import { RECURRING_OUTCOME, SESSION_KIND } from '../src/domain/types';
import {
  reconcilePendingRecurring,
  recordDailyGoalSnapshot,
  recordRecurringOutcome,
  recordRescheduleIfLater,
  recordTaskCompletion,
  snapshotDailyPlan,
  snapshotTaskTags,
} from '../src/application/tracking/telemetryTracker';
import {
  buildDeviceBreakdownData,
  buildGoalHistoryData,
  buildPlanAdherenceData,
  buildRescheduleRecurringData,
  buildTagTrendData,
  buildVelocityData,
} from '../src/application/analytics/telemetryAnalytics';

test('telemetryTracker records goals, tags, completions, reschedules, recurring outcomes, and plans', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const nowMs = Date.UTC(2026, 11, 22, 12, 0, 0);

  assert.equal(recordDailyGoalSnapshot(blob, '2026-12-22', 360), true);
  assert.equal(recordDailyGoalSnapshot(blob, '2026-12-22', 360), false);

  assert.equal(
    snapshotTaskTags(blob, [{ id: 't1', tagIds: ['tagA'] }], [{ id: 'tagA', title: 'Focus' }], new Set(['t1'])),
    true,
  );
  assert.deepEqual(blob.taskTags?.t1, ['tagA']);
  assert.equal(blob.tagTitles?.tagA, 'Focus');

  assert.equal(
    recordTaskCompletion(
      blob,
      { id: 't1', title: 'Task 1', projectId: 'p1', timeEstimate: 3600_000, timeSpent: 3000_000, created: nowMs - 7200_000 },
      nowMs,
      '2026-12-22',
    ),
    true,
  );
  assert.equal(recordTaskCompletion(blob, { id: 't1' }, nowMs, '2026-12-22'), false);

  assert.equal(recordRescheduleIfLater(blob, 't2', 'p1', '2026-12-22', '2026-12-21', nowMs), false);
  assert.equal(recordRescheduleIfLater(blob, 't2', 'p1', '2026-12-22', '2026-12-23', nowMs), true);
  assert.equal(recordRescheduleIfLater(blob, 't2', 'p1', '2026-12-22', '2026-12-23', nowMs), false);

  assert.equal(recordRecurringOutcome(blob, '2026-12-20', 'r1', 'Daily Review', RECURRING_OUTCOME.MISSED), true);
  assert.equal(recordRecurringOutcome(blob, '2026-12-20', 'r1', 'Daily Review', RECURRING_OUTCOME.SKIPPED), true);
  assert.equal(recordRecurringOutcome(blob, '2026-12-20', 'r1', 'Daily Review', RECURRING_OUTCOME.DONE), true);
  assert.equal(recordRecurringOutcome(blob, '2026-12-20', 'r1', 'Daily Review', RECURRING_OUTCOME.MISSED), false);

  blob.pendingRecurring = {
    oldRec: { taskId: 'oldRec', repeatCfgId: 'r2', dueDay: '2026-12-21', title: 'Standup' },
  };
  assert.equal(reconcilePendingRecurring(blob, [], [], { r2: { id: 'r2', title: 'Standup' } }, '2026-12-22'), true);
  assert.ok(blob.recurringEvents?.some((e) => e[0] === '2026-12-21' && e[1] === 'r2' && e[2] === RECURRING_OUTCOME.MISSED));

  assert.equal(snapshotDailyPlan(blob, [{ id: 't1', dueDay: '2026-12-22', isDone: false }], '2026-12-22'), true);
  assert.equal(snapshotDailyPlan(blob, [{ id: 't2', dueDay: '2026-12-22', isDone: false }], '2026-12-22'), false);
});

test('telemetryAnalytics computes all 6 views accurately', () => {
  const sec = Math.floor(Date.UTC(2026, 11, 22, 10, 0, 0) / 1000);
  const store = {
    sessions: [[sec, 3600, 't1', 'p1', SESSION_KIND.WORK]] as Array<[number, number, string, string, 0]>,
    summaries: {},
    taskTitles: { t1: 'Task 1' },
    projectTitles: { p1: 'Proj' },
    taskParents: {},
    taskTags: { t1: ['tagA'] },
    tagTitles: { tagA: 'Deep' },
    dailyGoals: { '2026-12-22': 50 },
    completions: [[sec + 3600, 't1', 'p1', 3600_000, 3600_000, sec]] as Array<[number, string, string, number, number, number]>,
    reschedules: [[sec, 't2', 'p1', '2026-12-22', '2026-12-23']] as Array<[number, string, string, string, string]>,
    recurringEvents: [['2026-12-22', 'r1', RECURRING_OUTCOME.SKIPPED]] as Array<[string, string, 0 | 1 | 2]>,
    recurringTitles: { r1: 'Journal' },
    pendingRecurring: {},
    planSnapshots: { '2026-12-22': ['t1', 't2'] },
    deviceBuckets: [{ deviceId: 'dev1', label: 'Laptop', sessions: [[sec, 3600, 't1', 'p1', SESSION_KIND.WORK]] as Array<[number, number, string, string, 0]> }],
    ownDeviceId: 'dev1',
    ownDeviceLabel: 'Laptop',
    taskNotes: {},
    habits: {},
    deletedHabitIds: [],
    deletedSessionKeys: [],
    activeSession: null,
    deviceCount: 1,
    pendingRollupCount: 0,
    oldestSessionMonth: '2026-12',
  };
  const sp = { tasks: [], archivedTasks: [], projects: [], tags: [] };
  const days = ['2026-12-22'];

  const vel = buildVelocityData(store, days, 0);
  assert.equal(vel.totalCompleted, 1);
  assert.equal(vel.accuracyPctByDay[0], 100);

  const tags = buildTagTrendData(store, sp, days, store.sessions, 0);
  assert.equal(tags.series[0]?.name, 'Deep');

  const rec = buildRescheduleRecurringData(store, days, 0);
  assert.equal(rec.totalReschedules, 1);
  assert.equal(rec.skippedCount, 1);

  const goal = buildGoalHistoryData(store, days, new Map([['2026-12-22', 3600]]), 360);
  assert.equal(goal.hitCount, 1);
  assert.equal(goal.currentStreak, 1);

  const dev = buildDeviceBreakdownData(store, days, 0);
  assert.equal(dev.items[0]?.label, 'Laptop');
  assert.equal(dev.totalMin, 60);

  const plan = buildPlanAdherenceData(store, days, 0);
  assert.equal(plan.adherencePct, 50);
});

test('reconcilePendingRecurring handles completed, live, new open, and archived recurring tasks', () => {
  const blob = createEmptyDeviceBlob('dev1');
  blob.pendingRecurring = {
    doneArchived: { taskId: 'tArch', repeatCfgId: 'rArch', dueDay: '2026-12-20', title: 'Old Review' },
    stillOpen: { taskId: 'tOpen', repeatCfgId: 'rOpen', dueDay: '2026-12-21', title: 'Still Here' },
    vanishedPast: { taskId: 'tGone', repeatCfgId: 'rGone', dueDay: '2026-12-20', title: 'Auto Deleted' },
  };
  const openTasks = [
    { id: 'tOpen', repeatCfgId: 'rOpen', dueDay: '2026-12-21', title: 'Still Here', isDone: false },
    { id: 'tNew', repeatCfgId: 'rNew', dueDay: '2026-12-22', title: 'New Habit', isDone: false },
    { id: 'tNewDone', repeatCfgId: 'rDone', dueDay: '2026-12-22', title: 'Done Today', isDone: true },
  ];
  const archivedTasks = [
    { id: 'tArch', repeatCfgId: 'rArch', dueDay: '2026-12-20', isDone: true, doneOn: Date.UTC(2026, 11, 20, 18, 0) },
  ];

  const changed = reconcilePendingRecurring(
    blob,
    openTasks,
    archivedTasks,
    { rNew: { id: 'rNew', title: 'New Habit' } },
    '2026-12-22',
  );
  assert.equal(changed, true);
  assert.ok(blob.recurringEvents?.some((e) => e[0] === '2026-12-20' && e[1] === 'rArch' && e[2] === RECURRING_OUTCOME.DONE));
  assert.ok(blob.recurringEvents?.some((e) => e[0] === '2026-12-20' && e[1] === 'rGone' && e[2] === RECURRING_OUTCOME.MISSED));
  assert.ok(blob.recurringEvents?.some((e) => e[0] === '2026-12-22' && e[1] === 'rDone' && e[2] === RECURRING_OUTCOME.DONE));
  assert.ok(blob.pendingRecurring?.tOpen);
  assert.ok(blob.pendingRecurring?.tNew);
  assert.equal(blob.pendingRecurring?.tArch, undefined);
  assert.equal(blob.pendingRecurring?.tGone, undefined);
  assert.equal(blob.pendingRecurring?.tNewDone, undefined);
});

test('telemetryTracker handles empty/invalid inputs cleanly', () => {
  const blob = createEmptyDeviceBlob('dev1');
  assert.equal(recordDailyGoalSnapshot(blob, '', 360), false);
  assert.equal(recordDailyGoalSnapshot(blob, '2026-12-22', 0), false);
  assert.equal(recordTaskCompletion(blob, { id: '' }, Date.now(), '2026-12-22'), false);
  assert.equal(recordRescheduleIfLater(blob, 't1', 'p1', null, '2026-12-23', Date.now()), false);
  assert.equal(recordRescheduleIfLater(blob, 't1', 'p1', '2026-12-22', '2026-12-22', Date.now()), false);
  assert.equal(recordRecurringOutcome(blob, '', 'r1', 'Title', RECURRING_OUTCOME.DONE), false);
  assert.equal(snapshotDailyPlan(blob, [], '2026-12-22'), false);
  assert.equal(snapshotDailyPlan(blob, [{ id: 't1', dueDay: '2026-12-22', isDone: false }], ''), false);
});

test('recordTaskCompletion reverse dedup detects recent duplicate and skips old days cleanly', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const nowSec = Math.floor(new Date(2026, 11, 27, 15, 0, 0).getTime() / 1000);
  const oldBase = nowSec - 200 * 86400;
  blob.completions = [];
  for (let i = 0; i < 5000; i++) {
    blob.completions.push([oldBase + i * 3000, `tOld${i}`, 'p1', 60_000, 60_000, oldBase + i * 3000 - 60]);
  }
  const doneMs = nowSec * 1000;
  blob.completions.push([nowSec, 'tDup', 'p1', 60_000, 60_000, nowSec - 60]);

  // Duplicate today returns false immediately via reverse scan
  assert.equal(recordTaskCompletion(blob, { id: 'tDup', projectId: 'p1', doneOn: doneMs }, doneMs, '2026-12-27', 0), false);
  assert.equal(blob.completions.length, 5001);

  // Earlier day duplicate is still detected accurately when matching dayKey is passed
  const earlierSec = oldBase + 100 * 3000;
  const earlierDate = new Date(earlierSec * 1000);
  const earlierDayKey = `${earlierDate.getFullYear()}-${String(earlierDate.getMonth() + 1).padStart(2, '0')}-${String(earlierDate.getDate()).padStart(2, '0')}`;
  assert.equal(
    recordTaskCompletion(blob, { id: 'tOld100', projectId: 'p1', doneOn: earlierSec * 1000 }, doneMs, earlierDayKey, 0),
    false,
  );

  // Brand-new completion appends cleanly
  assert.equal(recordTaskCompletion(blob, { id: 'tFresh', projectId: 'p1', doneOn: doneMs }, doneMs, '2026-12-27', 0), true);
  assert.equal(blob.completions.length, 5002);
});
