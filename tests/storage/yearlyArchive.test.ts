import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, RECURRING_OUTCOME, SessionTuple } from '../../src/domain/types';
import { createEmptyDeviceBlob } from '../../src/domain/config';
import {
  archiveKey,
  compressYearlyArchive,
  extractExpiredToYearlyArchives,
  mergeYearlyArchive,
  parseArchiveKey,
  parseYearlyArchive,
} from '../../src/application/storage/yearlyArchive';
import { clearStorageMemoCaches, loadMergedStore } from '../../src/application/storage/mergedStoreLoader';
import { createMemoryBackend } from './fixtures';

test('yearlyArchive extracts, compresses, merges, and round-trips expired sessions & telemetry', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const oldSec = Math.floor(new Date(2024, 5, 10, 9, 0).getTime() / 1000);
  const newSec = Math.floor(new Date(2026, 11, 20, 9, 0).getTime() / 1000);
  blob.sessions = [
    [oldSec, 1800, 'tOld', 'pOld', 0],
    [newSec, 1200, 'tNew', 'pNew', 0],
  ];
  blob.taskTitles = { tOld: 'Old Task', tNew: 'New Task' };
  blob.projectTitles = { pOld: 'Old Proj', pNew: 'New Proj' };
  blob.taskTags = { tOld: ['tag1'] };
  blob.tagTitles = { tag1: 'Focus' };
  blob.dailyGoals = { '2024-06-10': 240, '2026-12-20': 360 };
  blob.completions = [
    [oldSec + 1800, 'tOld', 'pOld', 1800_000, 1800_000, oldSec],
    [newSec + 1200, 'tNew', 'pNew', 1200_000, 1200_000, newSec],
  ];
  blob.reschedules = [
    [oldSec, 'tOld', 'pOld', '2024-06-09', '2024-06-10'],
    [newSec, 'tNew', 'pNew', '2026-12-19', '2026-12-20'],
  ];
  blob.recurringEvents = [
    ['2024-06-10', 'rc1', RECURRING_OUTCOME.DONE],
    ['2026-12-20', 'rc1', RECURRING_OUTCOME.DONE],
  ];
  blob.recurringTitles = { rc1: 'Standup' };
  blob.planSnapshots = { '2024-06-10': ['tOld'], '2026-12-20': ['tNew'] };

  const byYear = extractExpiredToYearlyArchives(
    blob,
    { ...DEFAULT_CONFIG, retentionMonths: 12 },
    new Date(2026, 11, 27).getTime(),
    0,
  );
  assert.deepEqual(Array.from(byYear.keys()), ['2024']);
  const arch2024 = byYear.get('2024')!;
  assert.equal(arch2024.sessions.length, 1);
  assert.equal(arch2024.completions.length, 1);
  assert.equal(arch2024.reschedules.length, 1);
  assert.equal(arch2024.recurringEvents.length, 1);
  assert.equal(arch2024.dailyGoals['2024-06-10'], 240);
  assert.equal(arch2024.taskTitles.tOld, 'Old Task');
  assert.equal(arch2024.tagTitles.tag1, 'Focus');
  assert.equal(arch2024.recurringTitles.rc1, 'Standup');
  assert.equal(blob.completions.length, 1);
  assert.equal(blob.reschedules.length, 1);
  assert.equal(blob.recurringEvents.length, 1);
  assert.equal(blob.dailyGoals['2024-06-10'], undefined);
  assert.equal(blob.dailyGoals['2026-12-20'], 360);
  assert.deepEqual(blob.planSnapshots, { '2026-12-20': ['tNew'] });

  const compressed = compressYearlyArchive(arch2024);
  assert.ok(compressed.startsWith('deflate1:'));
  const restored = parseYearlyArchive(compressed, 'dev1', '2024');
  assert.equal(restored.sessions.length, 1);
  assert.equal(restored.taskTitles.tOld, 'Old Task');
  assert.equal(mergeYearlyArchive(restored, arch2024).sessions.length, 1);

  assert.equal(parseArchiveKey('invalid'), null);
  assert.deepEqual(parseArchiveKey(archiveKey('dev1', '2024')), { deviceId: 'dev1', year: '2024' });
  assert.equal(parseYearlyArchive('deflate1:!!!bad', 'dev1', '2024').sessions.length, 0);
  assert.equal(parseYearlyArchive('{bad', 'dev1', '2024').sessions.length, 0);
  assert.equal(parseYearlyArchive(null, 'dev1', '2024').sessions.length, 0);
});

test('loadMergedStore loads cold yearly archives on demand and applies tombstones to archived sessions', async () => {
  clearStorageMemoCaches();
  const s2024: SessionTuple = [Math.floor(new Date(2024, 3, 15, 10, 0).getTime() / 1000), 1800, 't24', 'p1', 0];
  const s2025: SessionTuple = [Math.floor(new Date(2025, 4, 15, 10, 0).getTime() / 1000), 1800, 't25', 'p1', 0];
  const arch24 = compressYearlyArchive({
    schema: 1,
    deviceId: 'dev1',
    year: '2024',
    updatedAt: 100,
    sessions: [s2024],
    taskTitles: { t24: 'Archive 2024' },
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
  const arch25 = compressYearlyArchive({
    schema: 1,
    deviceId: 'dev1',
    year: '2025',
    updatedAt: 200,
    sessions: [s2025],
    taskTitles: { t25: 'Archive 2025' },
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

  const backend = createMemoryBackend({
    [archiveKey('dev1', '2024')]: arch24,
    [archiveKey('dev1', '2025')]: arch25,
  });
  const ownBlob = createEmptyDeviceBlob('dev1');

  const hotOnly = await loadMergedStore(backend, 'dev1', ownBlob, DEFAULT_CONFIG, Date.now(), 0, {}, undefined, false, []);
  assert.equal(hotOnly.sessions.length, 0);
  assert.deepEqual(hotOnly.archiveInfo?.years, ['2024', '2025']);
  assert.deepEqual(hotOnly.archiveInfo?.loadedYears, []);

  const only24 = await loadMergedStore(backend, 'dev1', ownBlob, DEFAULT_CONFIG, Date.now(), 0, {}, undefined, false, ['2024']);
  assert.equal(only24.sessions.length, 1);
  assert.equal(only24.taskTitles.t24, 'Archive 2024');
  assert.deepEqual(only24.archiveInfo?.loadedYears, ['2024']);

  ownBlob.deletedSessionKeys = [`${s2024[0]}:${s2024[1]}:t24:0`];
  const allWithTombstone = await loadMergedStore(backend, 'dev1', ownBlob, DEFAULT_CONFIG, Date.now(), 0, {}, undefined, false, 'all');
  assert.equal(allWithTombstone.sessions.length, 1);
  assert.equal(allWithTombstone.sessions[0][2], 't25');
});
