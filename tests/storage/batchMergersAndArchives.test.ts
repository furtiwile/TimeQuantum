import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, RECURRING_OUTCOME, SessionTuple } from '../../src/domain/types';
import { createEmptyDeviceBlob } from '../../src/domain/config';
import {
  mergeCompletionTupleLists,
  mergeRecurringEventTupleLists,
  mergeRescheduleTupleLists,
} from '../../src/application/storage/mergeHelpers';
import { deduplicateSessions, mergeMonthlySummaryMaps } from '../../src/application/storage/retentionService';
import { archiveKey, compressYearlyArchive } from '../../src/application/storage/yearlyArchive';
import { clearStorageMemoCaches, loadMergedStore } from '../../src/application/storage/mergedStoreLoader';
import { createMemoryBackend } from './fixtures';

test('cold yearly archives do not inflate pendingRollupCount or shift oldestSessionMonth', async () => {
  clearStorageMemoCaches();
  const hotRecent: SessionTuple = [Math.floor(new Date(2026, 11, 20, 9, 0).getTime() / 1000), 1800, 'tHot', 'p1', 0];
  const coldOld: SessionTuple = [Math.floor(new Date(2024, 2, 10, 9, 0).getTime() / 1000), 1800, 'tCold', 'p1', 0];
  const arch24 = compressYearlyArchive({
    schema: 1,
    deviceId: 'dev1',
    year: '2024',
    updatedAt: 100,
    sessions: [coldOld],
    taskTitles: { tCold: 'Cold 2024' },
    projectTitles: { p1: 'Proj' },
    taskParents: {},
    taskTags: {},
    tagTitles: {},
    dailyGoals: {},
    completions: [],
    reschedules: [],
    recurringEvents: [],
    recurringTitles: {},
    planSnapshots: {},
  });

  const ownBlob = createEmptyDeviceBlob('dev1');
  ownBlob.sessions = [hotRecent];
  const backend = createMemoryBackend({ [archiveKey('dev1', '2024')]: arch24 });

  const merged = await loadMergedStore(
    backend,
    'dev1',
    ownBlob,
    { ...DEFAULT_CONFIG, retentionMonths: 6 },
    new Date(2026, 11, 27).getTime(),
    0,
    {},
    undefined,
    false,
    ['2024'],
  );
  assert.equal(merged.sessions.length, 2);
  assert.equal(merged.pendingRollupCount, 0);
  assert.equal(merged.oldestSessionMonth, '2026-12');
});

test('batch mergers deduplicate lists, honor recurring outcome precedence, and accumulate monthly summaries', () => {
  const comps = mergeCompletionTupleLists([
    [[100, 't1', 'p1', 60, 60, 90]],
    [[100, 't1', 'p1', 60, 60, 90], [200, 't2', 'p1', 30, 30, 150]],
  ]);
  assert.equal(comps.length, 2);

  const resch = mergeRescheduleTupleLists([
    [[100, 't1', 'p1', '2026-12-20', '2026-12-21']],
    [[150, 't1', 'p1', '2026-12-20', '2026-12-21'], [200, 't2', 'p1', '2026-12-20', '2026-12-22']],
  ]);
  assert.equal(resch.length, 2);

  const rec = mergeRecurringEventTupleLists([
    [['2026-12-20', 'r1', RECURRING_OUTCOME.MISSED]],
    [['2026-12-20', 'r1', RECURRING_OUTCOME.SKIPPED], ['2026-12-21', 'r1', RECURRING_OUTCOME.DONE]],
    [['2026-12-20', 'r1', RECURRING_OUTCOME.DONE], ['2026-12-21', 'r1', RECURRING_OUTCOME.MISSED]],
  ]);
  const r20 = rec.find((e) => e[0] === '2026-12-20');
  const r21 = rec.find((e) => e[0] === '2026-12-21');
  assert.equal(r20?.[2], RECURRING_OUTCOME.DONE);
  assert.equal(r21?.[2], RECURRING_OUTCOME.DONE);

  const baseSum = (workSec: number) => ({
    month: '2026-01',
    workSec,
    breakSec: 60,
    breakCount: 1,
    sessionCount: 2,
    deepWorkSec: 300,
    contextSwitches: 1,
    byProject: { p1: workSec },
    sessionBuckets: [1, 1, 0, 0, 0, 0, 0],
    breakBuckets: [1, 0, 0, 0, 0, 0],
    hourTotalsSec: new Array(24).fill(0),
  });
  const mergedSums = mergeMonthlySummaryMaps([
    { '2026-01': baseSum(1000) },
    undefined,
    { '2026-01': baseSum(2000) },
  ]);
  assert.equal(mergedSums['2026-01'].workSec, 3000);
  assert.equal(mergedSums['2026-01'].byProject.p1, 3000);
  assert.equal(mergedSums['2026-01'].sessionBuckets[0], 2);
});

test('loadMergedStore handles >70,000 sessions without stack overflow', async () => {
  clearStorageMemoCaches();
  const baseSec = Math.floor(new Date(2026, 0, 1, 8, 0).getTime() / 1000);
  const bigSessions: SessionTuple[] = new Array(70_005);
  for (let i = 0; i < bigSessions.length; i++) {
    bigSessions[i] = [baseSec + i * 10, 5, 't1', 'p1', 0];
  }
  const ownBlob = createEmptyDeviceBlob('dev1');
  ownBlob.sessions = bigSessions;

  const merged = await loadMergedStore(
    createMemoryBackend(),
    'dev1',
    ownBlob,
    DEFAULT_CONFIG,
    (baseSec + 800_000) * 1000,
    0,
  );
  assert.equal(merged.sessions.length, 70_005);
  assert.equal(merged.deviceBuckets[0].sessions.length, 70_005);
});

test('deduplicateSessions fast path, equal-START_SEC max-duration dedup, and sorted batch mergers', () => {
  // Single sorted valid unique list fast path
  const clean: SessionTuple[] = [
    [100, 60, 't1', 'p1', 0],
    [200, 120, 't2', 'p1', 0],
  ];
  const fast = deduplicateSessions([clean]);
  assert.deepEqual(fast, clean);
  assert.notEqual(fast, clean);

  // Multi-list equal-START_SEC run keeps max duration and first on tie, filters invalid tuples
  const multi = deduplicateSessions([
    [
      [200, 60, 't1', 'p1', 0],
      [100, 30, 't2', 'p1', 0],
      ['bad' as unknown as number, 60, 't3', 'p1', 0],
    ],
    [
      [200, 180, 't1', 'p2', 0],
      [100, 30, 't2', 'p9', 0], // tie preserves first (p1)
    ],
  ]);
  assert.equal(multi.length, 2);
  assert.deepEqual(multi[0], [100, 30, 't2', 'p1', 0]);
  assert.deepEqual(multi[1], [200, 180, 't1', 'p2', 0]);

  // Batch completion and reschedule mergers return tuples strictly sorted ascending by [0]
  const comps = mergeCompletionTupleLists([
    [[300, 't3', 'p1', 0, 0, 0], [100, 't1', 'p1', 0, 0, 0]],
    [[200, 't2', 'p1', 0, 0, 0], [100, 't1', 'p1', 0, 0, 0]],
  ]);
  assert.deepEqual(comps.map((c) => c[0]), [100, 200, 300]);

  const resch = mergeRescheduleTupleLists([
    [[300, 't3', 'p1', '2026-12-20', '2026-12-21']],
    [[100, 't1', 'p1', '2026-12-20', '2026-12-22'], [200, 't1', 'p1', '2026-12-20', '2026-12-22']],
  ]);
  assert.deepEqual(resch.map((r) => r[0]), [100, 300]);
});

test('loadMergedStore warm memoization reuses collections, refreshes live fields, and invalidates cleanly', async () => {
  clearStorageMemoCaches();
  const baseSec = Math.floor(new Date(2026, 11, 20, 9, 0).getTime() / 1000);
  const ownBlob = createEmptyDeviceBlob('dev1');
  ownBlob.deviceLabel = 'Desk A';
  ownBlob.sessions = [[baseSec, 600, 't1', 'p1', 0]];
  const backend = createMemoryBackend();
  const nowMs = (baseSec + 3600) * 1000;

  const first = await loadMergedStore(backend, 'dev1', ownBlob, DEFAULT_CONFIG, nowMs, 0);
  const second = await loadMergedStore(backend, 'dev1', ownBlob, DEFAULT_CONFIG, nowMs, 0);
  assert.equal(second.sessions, first.sessions);

  // Refreshes ownDeviceLabel and activeSession on warm hit
  ownBlob.deviceLabel = 'Desk B';
  ownBlob.activeSession = {
    taskId: 'tLive',
    taskTitle: 'Live',
    projectId: 'p1',
    projectTitle: 'Alpha',
    startMs: nowMs - 60_000,
    startTimeSpentMs: 0,
    lastHeartbeatMs: nowMs,
    dayKey: '2026-12-20',
  };
  const third = await loadMergedStore(backend, 'dev1', ownBlob, DEFAULT_CONFIG, nowMs, 0);
  assert.equal(third.sessions, first.sessions);
  assert.equal(third.ownDeviceLabel, 'Desk B');
  assert.equal(third.activeSession?.taskId, 'tLive');

  // Adding a session invalidates memo cache
  ownBlob.sessions.push([baseSec + 900, 300, 't2', 'p1', 0]);
  const fourth = await loadMergedStore(backend, 'dev1', ownBlob, DEFAULT_CONFIG, nowMs, 0);
  assert.notEqual(fourth.sessions, first.sessions);
  assert.equal(fourth.sessions.length, 2);

  // clearStorageMemoCaches forces full rebuild
  clearStorageMemoCaches();
  const fifth = await loadMergedStore(backend, 'dev1', ownBlob, DEFAULT_CONFIG, nowMs, 0);
  assert.notEqual(fifth.sessions, fourth.sessions);

  // In-place mutations to any of the 6 optional telemetry maps invalidate memo cache
  const cases: Array<() => void> = [
    () => { ownBlob.taskParents = { ...(ownBlob.taskParents || {}), t1: 'parent1' }; },
    () => { ownBlob.tagTitles = { ...(ownBlob.tagTitles || {}), tag1: 'Deep' }; },
    () => { ownBlob.dailyGoals = { ...(ownBlob.dailyGoals || {}), '2026-12-20': 300 }; },
    () => { ownBlob.recurringTitles = { ...(ownBlob.recurringTitles || {}), rc1: 'Standup' }; },
    () => { ownBlob.pendingRecurring = { ...(ownBlob.pendingRecurring || {}), tR: { taskId: 'tR', repeatCfgId: 'rc1', dueDay: '2026-12-21', title: 'Standup' } }; },
    () => { ownBlob.planSnapshots = { ...(ownBlob.planSnapshots || {}), '2026-12-20': ['t1'] }; },
  ];
  let prevRef = fifth.sessions;
  for (const mutate of cases) {
    mutate();
    const next = await loadMergedStore(backend, 'dev1', ownBlob, DEFAULT_CONFIG, nowMs, 0);
    assert.notEqual(next.sessions, prevRef);
    prevRef = next.sessions;
  }
});
