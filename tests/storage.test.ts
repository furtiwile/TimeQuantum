import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, DEFAULT_PREFS, DEFAULT_TOGGLES, RECURRING_OUTCOME, STORAGE_KEYS, SessionTuple } from '../src/domain/types';
import type { DeviceStoragePort } from '../src/domain/interfaces';
import {
  MOBILE_ESSENTIALS_TOGGLES,
  bucketIndex,
  createEmptyDeviceBlob,
  createPowerPreset,
  hasPendingHookDetach,
  isValidSessionTuple,
  normalizeConfig,
  normalizeDevicePowerPrefs,
  normalizePrefs,
  parseDeviceBlob,
  resolveEffectiveToggles,
  sanitizeStringArray,
  sanitizeStringMap,
} from '../src/domain/config';
import {
  applyRetentionRollup,
  mergeMonthlySummaries,
  pruneTitleCaches,
} from '../src/application/storage/retentionService';
import {
  buildBackupPayload,
  getDueAutoBackupMonth,
  mergeBackupIntoBlob,
} from '../src/application/storage/backupService';
import {
  deleteDisabledHabitsFromBlob,
  deleteHabitFromBlob,
  mergeHabits,
  restoreHabitInBlob,
} from '../src/application/storage/habitStore';
import { discoverDeviceKeys, getOrCreateDeviceId, loadMergedStore } from '../src/infrastructure/syncedStorage';

function createMemoryBackend(initial: Record<string, string> = {}): DeviceStoragePort & { map: Map<string, string>; secrets: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  const secrets = new Map<string, string>();
  return {
    map,
    secrets,
    persistDataSynced: async (dataStr, key) => { map.set(key || '__default__', dataStr); },
    loadSyncedData: async (key) => map.get(key || '__default__') ?? null,
    listSyncedDataKeys: async (prefix = '') => Array.from(map.keys()).filter((k) => k.startsWith(prefix)).sort(),
    getSecret: async (key) => secrets.get(key) ?? null,
    setSecret: async (key, val) => { secrets.set(key, val); },
  };
}

test('normalizeConfig clamps ranges and applies defaults', () => {
  assert.deepEqual(normalizeConfig(null), DEFAULT_CONFIG);
  const c = normalizeConfig({
    maxBreakGapMinutes: 9999,
    minSessionSeconds: -10,
    dailyGoalMinutes: 100.6,
    deepWorkThresholdMinutes: 5,
    retentionMonths: 200,
    onlyActiveDaysInAverages: false,
    minActiveDayMinutes: 0,
    autoMonthlyBackup: true,
  });
  assert.equal(c.maxBreakGapMinutes, 360);
  assert.equal(c.minSessionSeconds, 0);
  assert.equal(c.dailyGoalMinutes, 101);
  assert.equal(c.deepWorkThresholdMinutes, 10);
  assert.equal(c.retentionMonths, 60);
  assert.equal(c.onlyActiveDaysInAverages, false);
  assert.equal(c.minActiveDayMinutes, 1);
  assert.equal(c.autoMonthlyBackup, true);
});

test('normalizePrefs handles invalid input, year tab, task grouping, and partial toggles', () => {
  assert.deepEqual(normalizePrefs(null), DEFAULT_PREFS);
  assert.deepEqual(normalizePrefs('bad'), DEFAULT_PREFS);

  const p = normalizePrefs({ activeTab: 'habits', groupBy: 'task', selectedProjectId: 'p1', selectedTagId: 't1', hoverIdleRefreshSeconds: 90.4, toggles: { showChartGantt: false } });
  assert.equal(p.activeTab, 'habits');
  assert.equal(p.groupBy, 'task');
  assert.equal(p.hoverIdleRefreshSeconds, 90);
  assert.equal(p.toggles.showChartGantt, false);
  assert.equal(p.toggles.showChartDailyBars, true);
  assert.equal(normalizePrefs({ activeTab: 'year', hoverIdleRefreshSeconds: -5 }).hoverIdleRefreshSeconds, 0);
  assert.equal(normalizePrefs({ hoverIdleRefreshSeconds: 99999 }).hoverIdleRefreshSeconds, 3600);
  assert.equal(normalizePrefs({ activeTab: 'year' }).activeTab, 'year');
  assert.equal(normalizePrefs({ activeTab: 'activity' }).activeTab, 'activity');

  const fb = normalizePrefs({ activeTab: 'bad', groupBy: 'bad', selectedProjectId: 123, selectedTagId: null });
  assert.equal(fb.activeTab, 'today');
  assert.equal(fb.groupBy, 'project');
  assert.equal(fb.selectedProjectId, 'all');
  assert.equal(fb.selectedTagId, 'all');
});

test('parseDeviceBlob, sanitizeStringMap, and isValidSessionTuple validate safely', () => {
  assert.equal(parseDeviceBlob(null, 'd1').deviceId, 'd1');
  assert.equal(parseDeviceBlob('{bad', 'd2').deviceId, 'd2');
  assert.equal(parseDeviceBlob('null', 'd3').deviceId, 'd3');

  const valid = parseDeviceBlob(JSON.stringify({ deviceId: 'devX', updatedAt: 1, sessions: [[100, 60, 't1', 'p1', 0], ['bad']], summaries: {}, taskTitles: { t1: 'One', bad: 42 }, projectTitles: { p1: 'Proj' }, deletedHabitIds: ['h9', '', 123, 'h9'] }), 'fb');
  assert.equal(valid.deviceId, 'devX');
  assert.equal(valid.sessions.length, 1);
  assert.deepEqual(valid.deletedHabitIds, ['h9']);
  assert.deepEqual(sanitizeStringArray('nope'), []);
  assert.deepEqual(sanitizeStringMap({ ok: 'yes', num: 1 }), { ok: 'yes' });
  assert.equal(isValidSessionTuple([100, -1, 't', 'p', 0]), false);
  assert.equal(bucketIndex(99999, [100, 200]), 2);
});

test('mergeMonthlySummaries combines overlapping months cleanly', () => {
  const sA = { '2026-01': { month: '2026-01', workSec: 100, breakSec: 20, breakCount: 1, sessionCount: 2, deepWorkSec: 60, contextSwitches: 1, byProject: { p1: 100 }, sessionBuckets: [1, 1, 0, 0, 0, 0, 0], breakBuckets: [1, 0, 0, 0, 0, 0], hourTotalsSec: new Array(24).fill(0) } };
  const sB = {
    '2026-01': { month: '2026-01', workSec: 200, breakSec: 30, breakCount: 2, sessionCount: 3, deepWorkSec: 120, contextSwitches: 2, byProject: { p1: 50, p2: 150 }, sessionBuckets: [0, 2, 1, 0, 0, 0, 0], breakBuckets: [0, 2, 0, 0, 0, 0], hourTotalsSec: new Array(24).fill(10) },
    '2026-02': { month: '2026-02', workSec: 50, breakSec: 0, breakCount: 0, sessionCount: 1, deepWorkSec: 0, contextSwitches: 0, byProject: {}, sessionBuckets: [1, 0, 0, 0, 0, 0, 0], breakBuckets: [0, 0, 0, 0, 0, 0], hourTotalsSec: new Array(24).fill(0) },
  };
  const merged = mergeMonthlySummaries(sA, sB);
  assert.equal(merged['2026-01'].workSec, 300);
  assert.equal(merged['2026-01'].byProject.p1, 150);
  assert.equal(merged['2026-02'].workSec, 50);
});

test('getOrCreateDeviceId uses secret store, localStorage fallback, and generated fallback', async () => {
  const secretBackend = createMemoryBackend();
  const id1 = await getOrCreateDeviceId(secretBackend);
  assert.equal(await getOrCreateDeviceId(secretBackend), id1);
  assert.equal(secretBackend.secrets.get(STORAGE_KEYS.DEVICE_SECRET_KEY), id1);

  const origLs = globalThis.localStorage;
  const lsMap = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => lsMap.get(k) ?? null, setItem: (k: string, v: string) => lsMap.set(k, v) } });
  try {
    const throwingSecret = { getSecret: async () => { throw new Error('no'); }, setSecret: async () => { throw new Error('no'); } };
    const lsId = await getOrCreateDeviceId(throwingSecret);
    assert.equal(await getOrCreateDeviceId(throwingSecret), lsId);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origLs });
  }

  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => { throw new Error('disabled'); }, setItem: () => { throw new Error('disabled'); } } });
  try {
    assert.ok((await getOrCreateDeviceId({})).length >= 6);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origLs });
  }
});

test('discovers multi-device blobs, handles errors, and uses fallback registry', async () => {
  const s1: SessionTuple = [1766300000, 1800, 't1', 'p1', 0];
  const s1Longer: SessionTuple = [1766300000, 1900, 't1', 'p1', 0];
  const devA = createEmptyDeviceBlob('devA');
  devA.sessions = [s1];
  devA.habits = { hDel: { id: 'hDel', title: 'Old', type: 'ClickCounter', countOnDay: { '2026-12-21': 1 } } };
  const devB = createEmptyDeviceBlob('devB');
  devB.sessions = [s1Longer, [1766303600, 900, 't2', 'p2', 0]];
  devB.deletedHabitIds = ['hDel'];

  const backend = createMemoryBackend({ [`${STORAGE_KEYS.DEVICE_KEY_PREFIX}devB`]: JSON.stringify(devB) });
  const merged = await loadMergedStore(backend, 'devA', devA, { ...DEFAULT_CONFIG, retentionMonths: 1 }, 1766310000 * 1000, 0);
  assert.equal(merged.deviceCount, 2);
  assert.equal(merged.sessions[0][1], 1900);
  assert.equal(merged.pendingRollupCount, 2);
  assert.deepEqual(merged.deletedHabitIds, ['hDel']);
  assert.equal(merged.habits.hDel, undefined);

  const failing: DeviceStoragePort = {
    persistDataSynced: async () => {},
    loadSyncedData: async () => { throw new Error('gone'); },
    listSyncedDataKeys: async () => { throw new Error('unsupported'); },
  };
  assert.deepEqual(await discoverDeviceKeys(failing, 'myDev'), [`${STORAGE_KEYS.DEVICE_KEY_PREFIX}myDev`]);
  assert.equal((await loadMergedStore({ ...failing, listSyncedDataKeys: async () => [`${STORAGE_KEYS.DEVICE_KEY_PREFIX}devA`, `${STORAGE_KEYS.DEVICE_KEY_PREFIX}devB`] }, 'devA', devA, DEFAULT_CONFIG, Date.now(), 0)).deviceCount, 1);

  const fallback = createMemoryBackend({ [STORAGE_KEYS.DEVICES_FALLBACK_KEY]: JSON.stringify(['otherDev']) });
  delete fallback.listSyncedDataKeys;
  assert.deepEqual(await discoverDeviceKeys(fallback, 'myDev'), [`${STORAGE_KEYS.DEVICE_KEY_PREFIX}myDev`, `${STORAGE_KEYS.DEVICE_KEY_PREFIX}otherDev`]);
});

test('applyRetentionRollup avoids double-counting explicit breaks and prunes unused titles', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const nowMs = new Date(2026, 11, 21, 12, 0, 0).getTime();
  assert.equal(applyRetentionRollup(blob, DEFAULT_CONFIG, nowMs, 0), 0);

  const oldStart = Math.floor(new Date(2025, 0, 10, 9, 0, 0).getTime() / 1000);
  const recentStart = Math.floor(new Date(2026, 11, 20, 9, 0, 0).getTime() / 1000);
  blob.sessions = [
    [oldStart, 1800, 'oldTask', 'oldProj', 0],
    [oldStart + 1800, 300, '', '', 1],
    [oldStart + 2400, 1800, 'oldTask2', 'oldProj', 0],
    [oldStart + 4800, 600, 'oldTask3', 'oldProj', 0],
    [recentStart, 1200, 'newTask', 'newProj', 0],
  ];
  blob.taskTitles = { oldTask: 'Old 1', oldTask2: 'Old 2', oldTask3: 'Old 3', newTask: 'New', liveTask: 'Live' };
  blob.projectTitles = { oldProj: 'Old Proj', newProj: 'New Proj', liveProj: 'Live Proj' };
  blob.activeSession = { taskId: 'liveTask', taskTitle: 'Live', projectId: 'liveProj', projectTitle: 'Live Proj', startMs: nowMs, startTimeSpentMs: 0, lastHeartbeatMs: nowMs, dayKey: '2026-12-21' };

  assert.equal(applyRetentionRollup(blob, { ...DEFAULT_CONFIG, retentionMonths: 12 }, nowMs, 0), 4);
  assert.equal(blob.summaries['2025-01'].workSec, 4200);
  assert.equal(blob.summaries['2025-01'].breakCount, 2);
  assert.equal(blob.summaries['2025-01'].breakSec, 900);
  assert.equal(blob.taskTitles.oldTask, undefined);
  assert.equal(blob.taskTitles.liveTask, 'Live');

  pruneTitleCaches(blob);
  assert.equal(blob.taskTitles.newTask, 'New');
});

test('backup merge is idempotent and getDueAutoBackupMonth respects toggle/marker', () => {
  const blob = createEmptyDeviceBlob('dev1');
  const s: SessionTuple = [1766300000, 1800, 't1', 'p1', 0];
  const payload = buildBackupPayload(
    {
      sessions: [s],
      summaries: { '2025-01': { month: '2025-01', workSec: 600, breakSec: 60, breakCount: 1, sessionCount: 1, deepWorkSec: 0, contextSwitches: 0, byProject: { p1: 600 }, sessionBuckets: [0, 1, 0, 0, 0, 0, 0], breakBuckets: [1, 0, 0, 0, 0, 0], hourTotalsSec: new Array(24).fill(0) } },
      taskTitles: { t1: 'Fix bug' },
      projectTitles: { p1: 'Core' },
      taskParents: { t1: 'parent1' },
      taskTags: {},
      tagTitles: {},
      dailyGoals: {},
      completions: [],
      reschedules: [],
      recurringEvents: [],
      recurringTitles: {},
      pendingRecurring: {},
      planSnapshots: {},
      deviceBuckets: [],
      ownDeviceId: 'dev1',
      ownDeviceLabel: '',
      taskNotes: { t1: 'Saved note' },
      habits: { h1: { id: 'h1', title: 'Read', type: 'ClickCounter', countOnDay: { '2026-12-21': 2 } } },
      deletedHabitIds: ['hRemoved'],
      deletedSessionKeys: [],
      activeSession: null,
      deviceCount: 1,
      pendingRollupCount: 0,
      oldestSessionMonth: '2025-12',
    },
    1766300000 * 1000,
  );
  assert.equal(mergeBackupIntoBlob(blob, payload).addedSessions, 1);
  assert.equal(mergeBackupIntoBlob(blob, payload).addedSessions, 0);
  assert.equal(blob.summaries['2025-01'].workSec, 600);
  assert.equal(blob.taskParents?.t1, 'parent1');
  assert.equal(blob.habits?.h1.countOnDay['2026-12-21'], 2);
  assert.deepEqual(blob.deletedHabitIds, ['hRemoved']);

  // Updating an existing habit's title/type & higher daily value updates in place
  mergeBackupIntoBlob(blob, {
    ...payload,
    habits: { h1: { id: 'h1', title: 'Reading', type: 'StopWatch', countOnDay: { '2026-12-21': 600_000 } } },
  });
  assert.equal(blob.habits?.h1.title, 'Reading');
  assert.equal(blob.habits?.h1.type, 'StopWatch');
  assert.equal(blob.habits?.h1.countOnDay['2026-12-21'], 600_000);

  const nov = Math.floor(new Date(2026, 10, 15, 10, 0, 0).getTime() / 1000);
  const dec = Math.floor(new Date(2026, 11, 15, 10, 0, 0).getTime() / 1000);
  assert.equal(getDueAutoBackupMonth(DEFAULT_CONFIG, '2026-12', null, [[nov, 1800, 't1', 'p1', 0]], 0), null);
  const enabled = { ...DEFAULT_CONFIG, autoMonthlyBackup: true };
  assert.equal(getDueAutoBackupMonth(enabled, '2026-12', null, [[nov, 1800, 't1', 'p1', 0]], 0), '2026-11');
  assert.equal(getDueAutoBackupMonth(enabled, '2026-12', '2026-11', [[nov, 1800, 't1', 'p1', 0]], 0), null);
  assert.equal(getDueAutoBackupMonth(enabled, '2026-12', null, [[dec, 1800, 't1', 'p1', 0]], 0), null);
});

test('habit deletion, restoration, disabled cleanup, and tombstone merge', () => {
  const blob = createEmptyDeviceBlob('dev1');
  blob.habits = {
    hActive: { id: 'hActive', title: 'Read', type: 'ClickCounter', isEnabled: true, countOnDay: { '2026-12-21': 1 } },
    hDisabled: { id: 'hDisabled', title: 'Old', type: 'ClickCounter', isEnabled: false, countOnDay: { '2026-12-20': 1 } },
  };

  const merged = mergeHabits(
    blob.habits,
    {
      hActive: { id: 'hActive', title: 'Read', type: 'ClickCounter', isEnabled: false, countOnDay: {} },
      hIgnored: { id: 'hIgnored', title: 'Ignored', type: 'ClickCounter', countOnDay: { '2026-12-21': 5 } },
    },
    new Set(['hIgnored']),
  );
  assert.equal(merged.changed, true);
  assert.equal(merged.merged.hActive.isEnabled, false);
  assert.equal(merged.merged.hIgnored, undefined);

  deleteHabitFromBlob(blob, 'hActive');
  assert.equal(blob.habits.hActive, undefined);
  assert.deepEqual(blob.deletedHabitIds, ['hActive']);

  restoreHabitInBlob(blob, 'hActive');
  assert.deepEqual(blob.deletedHabitIds, []);

  assert.equal(deleteDisabledHabitsFromBlob(blob), 1);
  assert.equal(blob.habits.hDisabled, undefined);
  assert.deepEqual(blob.deletedHabitIds, ['hDisabled']);
  assert.equal(deleteDisabledHabitsFromBlob(blob), 0);
});

test('createPowerPreset, normalizeDevicePowerPrefs, resolveEffectiveToggles, and hasPendingHookDetach', () => {
  const full = createPowerPreset('full', false);
  assert.equal(full.heartbeatMinutes, 5);
  assert.equal(full.enableActionHook, true);
  assert.equal(full.lazyMountCharts, false);
  assert.equal(full.useDeviceChartOverrides, false);

  const balancedMobile = createPowerPreset('balanced', true);
  assert.equal(balancedMobile.heartbeatMinutes, 10);
  assert.equal(balancedMobile.deferMaintenanceToUiOpen, true);
  assert.equal(balancedMobile.capChartDpr, true);
  assert.equal(balancedMobile.useDeviceChartOverrides, true);
  assert.equal(balancedMobile.deviceDefaultGroupBy, 'task');
  assert.equal(balancedMobile.deviceChartToggles.showChartGantt, true);
  assert.equal(balancedMobile.deviceChartToggles.showChartPlanAdherence, false);

  const ultra = createPowerPreset('ultra', true);
  assert.equal(ultra.heartbeatMinutes, 0);
  assert.equal(ultra.enableActionHook, false);
  assert.equal(ultra.enableTaskEventHooks, false);
  assert.equal(ultra.syncNotesOnDevice, false);
  assert.equal(ultra.layoutMode, 'mobile');

  const normalized = normalizeDevicePowerPrefs(
    {
      preset: 'custom',
      layoutMode: 'invalid',
      heartbeatMinutes: 99,
      deviceDefaultGroupBy: 'invalid',
      enableActionHook: false,
      deviceChartToggles: { showChartGantt: false, showChartVelocity: 'yes' as unknown as boolean },
    },
    true,
  );
  assert.equal(normalized.preset, 'custom');
  assert.equal(normalized.layoutMode, 'auto');
  assert.equal(normalized.heartbeatMinutes, 10);
  assert.equal(normalized.deviceDefaultGroupBy, 'task');
  assert.equal(normalized.enableActionHook, false);
  assert.deepEqual(normalized.deviceChartToggles, { showChartGantt: false });

  const synced = { ...DEFAULT_TOGGLES, showChartVelocity: true, showChartGantt: true };
  assert.equal(resolveEffectiveToggles(synced, full).showChartVelocity, true);
  const effectiveMobile = resolveEffectiveToggles(synced, {
    ...balancedMobile,
    deviceChartToggles: { ...MOBILE_ESSENTIALS_TOGGLES },
  });
  assert.equal(effectiveMobile.showChartGantt, true);
  assert.equal(effectiveMobile.showChartVelocity, false);

  assert.deepEqual(
    hasPendingHookDetach(ultra, { actionHook: false, taskEventHooks: false }),
    { action: false, taskEvents: false, any: false },
  );
  assert.deepEqual(
    hasPendingHookDetach(ultra, { actionHook: true, taskEventHooks: false }),
    { action: true, taskEvents: false, any: true },
  );
  assert.deepEqual(
    hasPendingHookDetach(ultra, { actionHook: true, taskEventHooks: true }),
    { action: true, taskEvents: true, any: true },
  );
});

test('full backup round-trip preserves all telemetry fields, pendingRecurring, and recurring outcome precedence', () => {
  const blob = createEmptyDeviceBlob('dev1');
  blob.recurringEvents = [
    ['2026-12-20', 'rc1', RECURRING_OUTCOME.MISSED],
    ['2026-12-21', 'rc1', RECURRING_OUTCOME.DONE],
  ];
  const s: SessionTuple = [1766300000, 1800, 't1', 'p1', 0];
  const payload = buildBackupPayload(
    {
      sessions: [s],
      summaries: {},
      taskTitles: { t1: 'Standup' },
      projectTitles: { p1: 'Team' },
      taskParents: {},
      taskTags: { t1: ['tag1'] },
      tagTitles: { tag1: 'meeting' },
      dailyGoals: { '2026-12-21': 300 },
      completions: [[1766301800, 't1', 'p1', 1800_000, 1800_000, 1766300000]],
      reschedules: [[1766300100, 't1', 'p1', '2026-12-20', '2026-12-21']],
      recurringEvents: [
        ['2026-12-20', 'rc1', RECURRING_OUTCOME.SKIPPED],
        ['2026-12-21', 'rc1', RECURRING_OUTCOME.MISSED],
      ],
      recurringTitles: { rc1: 'Daily Standup' },
      pendingRecurring: { t2: { taskId: 't2', repeatCfgId: 'rc1', dueDay: '2026-12-24', title: 'Daily Standup' } },
      planSnapshots: { '2026-12-24': ['t1', 't2'] },
      deviceBuckets: [{ deviceId: 'dev2', label: 'Phone', sessions: [s] }],
      ownDeviceId: 'dev1',
      ownDeviceLabel: 'Laptop',
      taskNotes: { t1: 'Sync note' },
      habits: {},
      deletedHabitIds: [],
      deletedSessionKeys: [],
      activeSession: null,
      deviceCount: 2,
      pendingRollupCount: 0,
      oldestSessionMonth: '2026-12',
    },
    1766300000 * 1000,
  );

  const result = mergeBackupIntoBlob(blob, payload);
  assert.equal(result.addedSessions, 1);
  assert.deepEqual(blob.taskTags?.t1, ['tag1']);
  assert.equal(blob.tagTitles?.tag1, 'meeting');
  assert.equal(blob.dailyGoals?.['2026-12-21'], 300);
  assert.equal(blob.completions?.length, 1);
  assert.equal(blob.reschedules?.length, 1);
  assert.equal(blob.recurringTitles?.rc1, 'Daily Standup');
  assert.equal(blob.pendingRecurring?.t2?.dueDay, '2026-12-24');
  assert.deepEqual(blob.planSnapshots?.['2026-12-24'], ['t1', 't2']);

  // SKIPPED beats MISSED, DONE stays above MISSED
  const rc20 = blob.recurringEvents?.find((e) => e[0] === '2026-12-20');
  const rc21 = blob.recurringEvents?.find((e) => e[0] === '2026-12-21');
  assert.equal(rc20?.[2], RECURRING_OUTCOME.SKIPPED);
  assert.equal(rc21?.[2], RECURRING_OUTCOME.DONE);
});

test('loadMergedStore skips remote notes when includeNotes is false and deduplicates remote note keys', async () => {
  const remoteArchiveKey = `${STORAGE_KEYS.NOTES_KEY_PREFIX}dev2`;
  const remoteRecentKey = `${STORAGE_KEYS.NOTES_RECENT_KEY_PREFIX}dev2`;
  const loadCounts = new Map<string, number>();
  const baseBackend = createMemoryBackend({
    [remoteArchiveKey]: JSON.stringify({ tOld: 'Archive note' }),
    [remoteRecentKey]: JSON.stringify({ tNew: 'Recent note' }),
  });
  const countingBackend: DeviceStoragePort = {
    ...baseBackend,
    loadSyncedData: async (key) => {
      const k = key || '';
      loadCounts.set(k, (loadCounts.get(k) || 0) + 1);
      return baseBackend.loadSyncedData(key);
    },
  };

  const ownBlob = createEmptyDeviceBlob('dev1');
  const withoutNotes = await loadMergedStore(
    countingBackend,
    'dev1',
    ownBlob,
    DEFAULT_CONFIG,
    1766300000 * 1000,
    0,
    { tOwn: 'Local' },
    undefined,
    false,
  );
  assert.deepEqual(withoutNotes.taskNotes, { tOwn: 'Local' });
  assert.equal(loadCounts.get(remoteArchiveKey) ?? 0, 0);
  assert.equal(loadCounts.get(remoteRecentKey) ?? 0, 0);

  const withNotes = await loadMergedStore(
    countingBackend,
    'dev1',
    ownBlob,
    DEFAULT_CONFIG,
    1766300000 * 1000,
    0,
    { tOwn: 'Local' },
    undefined,
    true,
  );
  assert.equal(withNotes.taskNotes.tOld, 'Archive note');
  assert.equal(withNotes.taskNotes.tNew, 'Recent note');
  assert.equal(withNotes.taskNotes.tOwn, 'Local');
  assert.equal(loadCounts.get(remoteArchiveKey), 1);
  assert.equal(loadCounts.get(remoteRecentKey), 1);
});
