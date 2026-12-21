import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, DEFAULT_PREFS, SessionTuple } from '../src/types';
import {
  DEVICE_KEY_PREFIX,
  DEVICE_SECRET_KEY,
  DEVICES_FALLBACK_KEY,
  StorageBackend,
  applyRetentionRollup,
  bucketIndex,
  buildBackupPayload,
  createEmptyDeviceBlob,
  discoverDeviceKeys,
  getDueAutoBackupMonth,
  getOrCreateDeviceId,
  isValidSessionTuple,
  loadMergedStore,
  mergeBackupIntoBlob,
  mergeMonthlySummaries,
  normalizeConfig,
  normalizePrefs,
  parseDeviceBlob,
  pruneTitleCaches,
} from '../src/storage';

function createMemoryBackend(initial: Record<string, string> = {}): StorageBackend & { map: Map<string, string>; secrets: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  const secrets = new Map<string, string>();
  return {
    map,
    secrets,
    persistDataSynced: async (dataStr, key) => {
      map.set(key || '__default__', dataStr);
    },
    loadSyncedData: async (key) => map.get(key || '__default__') ?? null,
    listSyncedDataKeys: async (prefix = '') =>
      Array.from(map.keys())
        .filter((k) => k.startsWith(prefix))
        .sort(),
    getSecret: async (key) => secrets.get(key) ?? null,
    setSecret: async (key, val) => {
      secrets.set(key, val);
    },
  };
}

test('normalizeConfig clamps ranges and applies defaults', () => {
  assert.deepEqual(normalizeConfig(null), DEFAULT_CONFIG);
  const clamped = normalizeConfig({
    maxBreakGapMinutes: 9999,
    minSessionSeconds: -10,
    dailyGoalMinutes: 100.6,
    deepWorkThresholdMinutes: 5,
    retentionMonths: 200,
    onlyActiveDaysInAverages: false,
    minActiveDayMinutes: 0,
  });
  assert.equal(clamped.maxBreakGapMinutes, 360);
  assert.equal(clamped.minSessionSeconds, 0);
  assert.equal(clamped.dailyGoalMinutes, 101);
  assert.equal(clamped.deepWorkThresholdMinutes, 10);
  assert.equal(clamped.retentionMonths, 60);
  assert.equal(clamped.onlyActiveDaysInAverages, false);
  assert.equal(clamped.minActiveDayMinutes, 1);
});

test('normalizePrefs handles invalid input and partial toggles', () => {
  assert.deepEqual(normalizePrefs(null), DEFAULT_PREFS);
  assert.deepEqual(normalizePrefs('bad'), DEFAULT_PREFS);
  const p = normalizePrefs({
    activeTab: 'month',
    groupBy: 'tag',
    selectedProjectId: 'p1',
    selectedTagId: 't1',
    toggles: { showChartGantt: false, showInsightCallouts: false },
  });
  assert.equal(p.activeTab, 'month');
  assert.equal(p.groupBy, 'tag');
  assert.equal(p.selectedProjectId, 'p1');
  assert.equal(p.selectedTagId, 't1');
  assert.equal(p.toggles.showChartGantt, false);
  assert.equal(p.toggles.showChartDailyBars, true);

  const fallback = normalizePrefs({ activeTab: 'invalid', groupBy: 'invalid', selectedProjectId: 123, selectedTagId: null });
  assert.equal(fallback.activeTab, 'today');
  assert.equal(fallback.groupBy, 'project');
  assert.equal(fallback.selectedProjectId, 'all');
  assert.equal(fallback.selectedTagId, 'all');

  const yearTab = normalizePrefs({ activeTab: 'year', groupBy: 'task' });
  assert.equal(yearTab.activeTab, 'year');
  assert.equal(yearTab.groupBy, 'task');
});

test('parseDeviceBlob and isValidSessionTuple validate safely', () => {
  assert.equal(parseDeviceBlob(null, 'd1').deviceId, 'd1');
  assert.equal(parseDeviceBlob('{not json', 'd2').deviceId, 'd2');
  assert.equal(parseDeviceBlob('null', 'd3').deviceId, 'd3');

  const valid = parseDeviceBlob(
    JSON.stringify({
      deviceId: 'realDev',
      updatedAt: 123,
      sessions: [
        [100, 60, 't1', 'p1', 0],
        ['bad', 60, 't1', 'p1', 0],
      ],
      summaries: {},
      taskTitles: { t1: 'One' },
      projectTitles: { p1: 'Proj' },
    }),
    'fallback',
  );
  assert.equal(valid.deviceId, 'realDev');
  assert.equal(valid.sessions.length, 1);
  assert.equal(isValidSessionTuple([100, -1, 't', 'p', 0]), false);
  assert.equal(bucketIndex(99999, [100, 200]), 2);
});

test('mergeMonthlySummaries combines overlapping months cleanly', () => {
  const sA = {
    '2026-01': {
      month: '2026-01',
      workSec: 100,
      breakSec: 20,
      breakCount: 1,
      sessionCount: 2,
      deepWorkSec: 60,
      contextSwitches: 1,
      byProject: { p1: 100 },
      sessionBuckets: [1, 1, 0, 0, 0, 0, 0],
      breakBuckets: [1, 0, 0, 0, 0, 0],
      hourTotalsSec: new Array(24).fill(0),
    },
  };
  const sB = {
    '2026-01': {
      month: '2026-01',
      workSec: 200,
      breakSec: 30,
      breakCount: 2,
      sessionCount: 3,
      deepWorkSec: 120,
      contextSwitches: 2,
      byProject: { p1: 50, p2: 150 },
      sessionBuckets: [0, 2, 1, 0, 0, 0, 0],
      breakBuckets: [0, 2, 0, 0, 0, 0],
      hourTotalsSec: new Array(24).fill(10),
    },
    '2026-02': {
      month: '2026-02',
      workSec: 50,
      breakSec: 0,
      breakCount: 0,
      sessionCount: 1,
      deepWorkSec: 0,
      contextSwitches: 0,
      byProject: {},
      sessionBuckets: [1, 0, 0, 0, 0, 0, 0],
      breakBuckets: [0, 0, 0, 0, 0, 0],
      hourTotalsSec: new Array(24).fill(0),
    },
  };
  const merged = mergeMonthlySummaries(sA, sB);
  assert.equal(merged['2026-01'].workSec, 300);
  assert.equal(merged['2026-01'].byProject.p1, 150);
  assert.equal(merged['2026-01'].byProject.p2, 150);
  assert.equal(merged['2026-01'].sessionBuckets[1], 3);
  assert.equal(merged['2026-02'].workSec, 50);
});

test('getOrCreateDeviceId uses secret store, localStorage fallback, and generated fallback', async () => {
  const secretBackend = createMemoryBackend();
  const id1 = await getOrCreateDeviceId(secretBackend);
  const id2 = await getOrCreateDeviceId(secretBackend);
  assert.equal(id1, id2);
  assert.equal(secretBackend.secrets.get(DEVICE_SECRET_KEY), id1);

  const throwingSecretBackend: StorageBackend = {
    persistDataSynced: async () => {},
    loadSyncedData: async () => null,
    getSecret: async () => {
      throw new Error('no secrets');
    },
    setSecret: async () => {
      throw new Error('no secrets');
    },
  };
  const origLocalStorage = globalThis.localStorage;
  const lsMap = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => lsMap.get(k) ?? null,
      setItem: (k: string, v: string) => lsMap.set(k, v),
    },
  });
  try {
    const lsId1 = await getOrCreateDeviceId(throwingSecretBackend);
    const lsId2 = await getOrCreateDeviceId(throwingSecretBackend);
    assert.equal(lsId1, lsId2);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origLocalStorage });
  }

  const bareBackend: StorageBackend = {
    persistDataSynced: async () => {},
    loadSyncedData: async () => null,
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => {
        throw new Error('localStorage disabled');
      },
      setItem: () => {},
    },
  });
  try {
    const generated = await getOrCreateDeviceId(bareBackend);
    assert.ok(generated.length >= 6);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origLocalStorage });
  }
});

test('discovers multi-device blobs via listSyncedDataKeys and merges/deduplicates', async () => {
  const s1: SessionTuple = [1766300000, 1800, 't1', 'p1', 0];
  const s1Longer: SessionTuple = [1766300000, 1900, 't1', 'p1', 0];
  const s2: SessionTuple = [1766303600, 900, 't2', 'p2', 0];

  const devA = createEmptyDeviceBlob('devA');
  devA.sessions = [s1];
  devA.taskTitles = { t1: 'Task 1' };

  const devB = createEmptyDeviceBlob('devB');
  devB.sessions = [s1Longer, s2];
  devB.taskTitles = { t2: 'Task 2' };

  const backend = createMemoryBackend({
    [`${DEVICE_KEY_PREFIX}devB`]: JSON.stringify(devB),
  });

  const merged = await loadMergedStore(backend, 'devA', devA, { ...DEFAULT_CONFIG, retentionMonths: 1 }, 1766310000 * 1000, 0);
  assert.equal(merged.deviceCount, 2);
  assert.equal(merged.sessions.length, 2);
  assert.equal(merged.sessions[0][1], 1900);
  assert.equal(merged.pendingRollupCount, 2);
  assert.equal(merged.taskTitles.t1, 'Task 1');
  assert.equal(merged.taskTitles.t2, 'Task 2');
});

test('handles vanished device key and listSyncedDataKeys failure gracefully', async () => {
  const backend: StorageBackend = {
    persistDataSynced: async () => {},
    loadSyncedData: async () => {
      throw new Error('vanished');
    },
    listSyncedDataKeys: async () => {
      throw new Error('unsupported');
    },
  };
  const keys = await discoverDeviceKeys(backend, 'myDev');
  assert.deepEqual(keys, [`${DEVICE_KEY_PREFIX}myDev`]);

  const devA = createEmptyDeviceBlob('devA');
  const merged = await loadMergedStore(
    {
      persistDataSynced: async () => {},
      loadSyncedData: async () => {
        throw new Error('gone');
      },
      listSyncedDataKeys: async () => [`${DEVICE_KEY_PREFIX}devA`, `${DEVICE_KEY_PREFIX}devB`],
    },
    'devA',
    devA,
    DEFAULT_CONFIG,
    Date.now(),
    0,
  );
  assert.equal(merged.deviceCount, 1);
});

test('falls back to self-healing ti:devices registry when listSyncedDataKeys is absent', async () => {
  const backend: StorageBackend & { map: Map<string, string> } = createMemoryBackend({
    [DEVICES_FALLBACK_KEY]: JSON.stringify(['otherDev']),
  });
  delete backend.listSyncedDataKeys;

  const keys = await discoverDeviceKeys(backend, 'myDev');
  assert.deepEqual(keys, [`${DEVICE_KEY_PREFIX}myDev`, `${DEVICE_KEY_PREFIX}otherDev`]);
  assert.deepEqual(JSON.parse(backend.map.get(DEVICES_FALLBACK_KEY) || '[]'), ['myDev', 'otherDev']);
});

test('rolls up expired work + explicit break sessions and preserves activeSession titles', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const nowMs = new Date(2026, 11, 21, 12, 0, 0).getTime();

  // No expired sessions returns 0
  assert.equal(applyRetentionRollup(blob, DEFAULT_CONFIG, nowMs, 0), 0);

  const oldStart = Math.floor(new Date(2025, 0, 10, 9, 0, 0).getTime() / 1000);
  const recentStart = Math.floor(new Date(2026, 11, 20, 9, 0, 0).getTime() / 1000);
  blob.sessions = [
    [oldStart, 1800, 'oldTask', 'oldProj', 0],
    [oldStart + 1800, 300, '', '', 1], // explicit break covers the gap to oldTask2
    [oldStart + 2400, 1800, 'oldTask2', 'oldProj', 0],
    [oldStart + 4800, 600, 'oldTask3', 'oldProj', 0], // implicit 600s gap (no explicit break)
    [recentStart, 1200, 'newTask', 'newProj', 0],
  ];
  blob.taskTitles = { oldTask: 'Old 1', oldTask2: 'Old 2', oldTask3: 'Old 3', newTask: 'New', liveTask: 'Live' };
  blob.projectTitles = { oldProj: 'Old Proj', newProj: 'New Proj', liveProj: 'Live Proj' };
  blob.activeSession = {
    taskId: 'liveTask',
    taskTitle: 'Live',
    projectId: 'liveProj',
    projectTitle: 'Live Proj',
    startMs: nowMs,
    startTimeSpentMs: 0,
    lastHeartbeatMs: nowMs,
    dayKey: '2026-12-21',
  };

  const rolled = applyRetentionRollup(blob, { ...DEFAULT_CONFIG, retentionMonths: 12 }, nowMs, 0);
  assert.equal(rolled, 4);
  assert.equal(blob.sessions.length, 1);
  assert.equal(blob.summaries['2025-01'].workSec, 4200);
  assert.equal(blob.summaries['2025-01'].breakCount, 2); // 1 explicit + 1 non-overlapping implicit gap
  assert.equal(blob.summaries['2025-01'].breakSec, 900);
  assert.equal(blob.taskTitles.oldTask, undefined);
  assert.equal(blob.taskTitles.liveTask, 'Live');
  assert.equal(blob.projectTitles.liveProj, 'Live Proj');

  pruneTitleCaches(blob);
  assert.equal(blob.taskTitles.newTask, 'New');
});

test('buildBackupPayload and mergeBackupIntoBlob round-trip cleanly', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const s: SessionTuple = [1766300000, 1800, 't1', 'p1', 0];
  const payload = buildBackupPayload(
    {
      sessions: [s],
      summaries: {
        '2025-01': {
          month: '2025-01',
          workSec: 600,
          breakSec: 60,
          breakCount: 1,
          sessionCount: 1,
          deepWorkSec: 0,
          contextSwitches: 0,
          byProject: { p1: 600 },
          sessionBuckets: [0, 1, 0, 0, 0, 0, 0],
          breakBuckets: [1, 0, 0, 0, 0, 0],
          hourTotalsSec: new Array(24).fill(0),
        },
      },
      taskTitles: { t1: 'Fix bug' },
      projectTitles: { p1: 'Core' },
      activeSession: null,
      deviceCount: 1,
      pendingRollupCount: 0,
      oldestSessionMonth: '2025-12',
    },
    1766300000 * 1000,
  );
  const res = mergeBackupIntoBlob(blob, payload);
  assert.equal(res.addedSessions, 1);
  assert.equal(blob.summaries['2025-01'].workSec, 600);
  assert.equal(blob.taskTitles.t1, 'Fix bug');

  // Re-importing the exact same backup must be idempotent for both sessions and summaries
  const resAgain = mergeBackupIntoBlob(blob, payload);
  assert.equal(resAgain.addedSessions, 0);
  assert.equal(blob.sessions.length, 1);
  assert.equal(blob.summaries['2025-01'].workSec, 600);
});

test('getDueAutoBackupMonth respects toggle, previous month data, and last backed-up marker', () => {
  const novStart = Math.floor(new Date(2026, 10, 15, 10, 0, 0).getTime() / 1000);
  const decStart = Math.floor(new Date(2026, 11, 15, 10, 0, 0).getTime() / 1000);
  const sessions: SessionTuple[] = [
    [novStart, 1800, 't1', 'p1', 0],
    [decStart, 1800, 't1', 'p1', 0],
  ];

  // Disabled by default
  assert.equal(getDueAutoBackupMonth(DEFAULT_CONFIG, '2026-12', null, sessions, 0), null);

  const enabled = { ...DEFAULT_CONFIG, autoMonthlyBackup: true };
  // Triggers when previous month has sessions and has not been backed up
  assert.equal(getDueAutoBackupMonth(enabled, '2026-12', null, sessions, 0), '2026-11');
  // Skips when already backed up
  assert.equal(getDueAutoBackupMonth(enabled, '2026-12', '2026-11', sessions, 0), null);
  // Skips when previous month has no sessions
  assert.equal(getDueAutoBackupMonth(enabled, '2026-12', null, [[decStart, 1800, 't1', 'p1', 0]], 0), null);
});
