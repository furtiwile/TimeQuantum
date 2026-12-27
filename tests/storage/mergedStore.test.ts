import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, STORAGE_KEYS, SessionTuple } from '../../src/domain/types';
import type { DeviceStoragePort } from '../../src/domain/interfaces';
import { createEmptyDeviceBlob } from '../../src/domain/config';
import { discoverDeviceKeys, getOrCreateDeviceId } from '../../src/infrastructure/syncedStorage';
import {
  clearStorageMemoCaches,
  loadMergedNotes,
  loadMergedStore,
  loadYearlyArchives,
} from '../../src/application/storage/mergedStoreLoader';
import { archiveKey, compressYearlyArchive } from '../../src/application/storage/yearlyArchive';
import { createMemoryBackend } from './fixtures';

test('getOrCreateDeviceId uses secret store, localStorage fallback, and generated fallback', async () => {
  const secretBackend = createMemoryBackend();
  const id1 = await getOrCreateDeviceId(secretBackend);
  assert.equal(await getOrCreateDeviceId(secretBackend), id1);
  assert.equal(secretBackend.secrets.get(STORAGE_KEYS.DEVICE_SECRET_KEY), id1);

  const origLs = globalThis.localStorage;
  const lsMap = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => lsMap.get(k) ?? null,
      setItem: (k: string, v: string) => lsMap.set(k, v),
    },
  });
  try {
    const throwingSecret = {
      getSecret: async () => {
        throw new Error('no');
      },
      setSecret: async () => {
        throw new Error('no');
      },
    };
    const lsId = await getOrCreateDeviceId(throwingSecret);
    assert.equal(await getOrCreateDeviceId(throwingSecret), lsId);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origLs });
  }

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => {
        throw new Error('disabled');
      },
      setItem: () => {
        throw new Error('disabled');
      },
    },
  });
  try {
    assert.ok((await getOrCreateDeviceId({})).length >= 6);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origLs });
  }
});

test('discovers multi-device blobs, handles errors, and uses fallback registry', async () => {
  clearStorageMemoCaches();
  const s1: SessionTuple = [1766300000, 1800, 't1', 'p1', 0];
  const s1Longer: SessionTuple = [1766300000, 1900, 't1', 'p1', 0];
  const devA = createEmptyDeviceBlob('devA');
  devA.sessions = [s1];
  devA.habits = { hDel: { id: 'hDel', title: 'Old', type: 'ClickCounter', countOnDay: { '2026-12-21': 1 } } };
  const devB = createEmptyDeviceBlob('devB');
  devB.sessions = [s1Longer, [1766303600, 900, 't2', 'p2', 0]];
  devB.deletedHabitIds = ['hDel'];

  const backend = createMemoryBackend({ [`${STORAGE_KEYS.DEVICE_KEY_PREFIX}devB`]: JSON.stringify(devB) });
  const merged = await loadMergedStore(
    backend,
    'devA',
    devA,
    { ...DEFAULT_CONFIG, retentionMonths: 1 },
    1766310000 * 1000,
    0,
  );
  assert.equal(merged.deviceCount, 2);
  assert.equal(merged.sessions[0][1], 1900);
  assert.equal(merged.pendingRollupCount, 2);
  assert.deepEqual(merged.deletedHabitIds, ['hDel']);
  assert.equal(merged.habits.hDel, undefined);

  const failing: DeviceStoragePort = {
    persistDataSynced: async () => {},
    loadSyncedData: async () => {
      throw new Error('gone');
    },
    listSyncedDataKeys: async () => {
      throw new Error('unsupported');
    },
  };
  assert.deepEqual(await discoverDeviceKeys(failing, 'myDev'), [`${STORAGE_KEYS.DEVICE_KEY_PREFIX}myDev`]);
  assert.equal(
    (
      await loadMergedStore(
        { ...failing, listSyncedDataKeys: async () => [`${STORAGE_KEYS.DEVICE_KEY_PREFIX}devA`, `${STORAGE_KEYS.DEVICE_KEY_PREFIX}devB`] },
        'devA',
        devA,
        DEFAULT_CONFIG,
        Date.now(),
        0,
      )
    ).deviceCount,
    1,
  );

  const fallback = createMemoryBackend({ [STORAGE_KEYS.DEVICES_FALLBACK_KEY]: JSON.stringify(['otherDev']) });
  delete fallback.listSyncedDataKeys;
  assert.deepEqual(await discoverDeviceKeys(fallback, 'myDev'), [
    `${STORAGE_KEYS.DEVICE_KEY_PREFIX}myDev`,
    `${STORAGE_KEYS.DEVICE_KEY_PREFIX}otherDev`,
  ]);
});

test('loadMergedStore skips remote notes when includeNotes is false and deduplicates remote note keys', async () => {
  clearStorageMemoCaches();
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

test('loadMergedStore filters tombstones before dedup and lets ownBlob metadata beat stale remote blobs', async () => {
  clearStorageMemoCaches();
  const remoteKey = `${STORAGE_KEYS.DEVICE_KEY_PREFIX}dev2`;
  const remoteBlob = createEmptyDeviceBlob('dev2');
  remoteBlob.updatedAt = 1000;
  remoteBlob.sessions = [[1766300000, 3600, 't1', 'p1', 0]];
  remoteBlob.taskTitles = { t1: 'Stale Remote Title' };

  const ownBlob = createEmptyDeviceBlob('dev1');
  ownBlob.updatedAt = 2000;
  ownBlob.deletedSessionKeys = ['1766300000:3600:t1:0'];
  ownBlob.sessions = [[1766300000, 1800, 't1', 'p1', 0]];
  ownBlob.taskTitles = { t1: 'Fresh Local Title' };

  const merged = await loadMergedStore(
    createMemoryBackend({ [remoteKey]: JSON.stringify(remoteBlob) }),
    'dev1',
    ownBlob,
    DEFAULT_CONFIG,
    1766305000 * 1000,
    0,
  );
  assert.equal(merged.sessions.length, 1);
  assert.equal(merged.sessions[0][1], 1800);
  assert.equal(merged.taskTitles.t1, 'Fresh Local Title');
});

test('mergedStoreLoader supports custom DeviceKeyDiscoverer DI, memo cache clearing, and archive eviction', async () => {
  clearStorageMemoCaches();
  const ownBlob = createEmptyDeviceBlob('dev1');
  const injectedBlob = createEmptyDeviceBlob('devInjected');
  injectedBlob.sessions = [[1766300000, 1200, 'tInj', 'p1', 0]];
  injectedBlob.taskTitles = { tInj: 'Injected Task' };

  const backend = createMemoryBackend({
    [`${STORAGE_KEYS.DEVICE_KEY_PREFIX}devInjected`]: JSON.stringify(injectedBlob),
  });
  let discovererCalls = 0;
  const customDiscoverer = async () => {
    discovererCalls += 1;
    return [`${STORAGE_KEYS.DEVICE_KEY_PREFIX}dev1`, `${STORAGE_KEYS.DEVICE_KEY_PREFIX}devInjected`];
  };

  const merged = await loadMergedStore(
    backend,
    'dev1',
    ownBlob,
    DEFAULT_CONFIG,
    1766305000 * 1000,
    0,
    {},
    undefined,
    false,
    [],
    customDiscoverer,
  );
  assert.equal(discovererCalls, 1);
  assert.equal(merged.deviceCount, 2);
  assert.equal(merged.taskTitles.tInj, 'Injected Task');

  // Calling loadYearlyArchives populates cache and evicts removed keys
  const arch24 = compressYearlyArchive({
    schema: 1,
    deviceId: 'dev1',
    year: '2024',
    updatedAt: 100,
    sessions: [[Math.floor(new Date(2024, 1, 1, 9, 0).getTime() / 1000), 600, 't24', 'p1', 0]],
    taskTitles: {},
    projectTitles: {},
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
  const archBackend = createMemoryBackend({ [archiveKey('dev1', '2024')]: arch24 });
  const firstArch = await loadYearlyArchives(archBackend, 'all');
  assert.equal(firstArch.archives.length, 1);
  assert.ok(firstArch.archiveInfo.totalCompressedBytes > 0);
  // Cached hit on second read
  const secondArch = await loadYearlyArchives(archBackend, 'all');
  assert.equal(secondArch.archives.length, 1);
  // Removing key evicts cache entry
  archBackend.map.delete(archiveKey('dev1', '2024'));
  const thirdArch = await loadYearlyArchives(archBackend, 'all');
  assert.equal(thirdArch.archives.length, 0);
  assert.equal(thirdArch.archiveInfo.totalCompressedBytes, 0);

  // loadMergedNotes without listSyncedDataKeys returns ownNotes only
  const noListBackend = createMemoryBackend();
  delete noListBackend.listSyncedDataKeys;
  assert.deepEqual(await loadMergedNotes(noListBackend, 'dev1', { t1: 'own' }), { t1: 'own' });

  // clearStorageMemoCaches resets cleanly
  clearStorageMemoCaches();
  const afterClear = await loadMergedNotes(
    createMemoryBackend({
      [`${STORAGE_KEYS.NOTES_KEY_PREFIX}dev2`]: JSON.stringify({ t1: 'longer remote note' }),
    }),
    'dev1',
    { t1: 'short' },
  );
  assert.equal(afterClear.t1, 'longer remote note');
});
