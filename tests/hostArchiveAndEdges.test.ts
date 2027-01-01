import assert from 'node:assert/strict';
import test from 'node:test';
import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import { DEFAULT_CONFIG, STORAGE_KEYS } from '../src/domain/types';
import { createPowerPreset } from '../src/domain/config';
import { formatDayKey } from '../src/domain/time';
import { archiveExpiredOwnData } from '../src/entrypoints/host/archiveSync';
import { createHostRuntime } from '../src/entrypoints/host/hostState';
import { registerMessageRouter } from '../src/entrypoints/host/messageRouter';
import { registerCoreHooks, registerActionHookIfNeeded, registerTaskEventHooksIfNeeded } from '../src/entrypoints/host/hooks';
import { enqueuePersistArchiveNotes, enqueuePersistRecentNotes, ensureNotesLoaded } from '../src/entrypoints/host/notesSync';
import { syncHeartbeatTimer } from '../src/entrypoints/host/heartbeat';
import { archiveKey } from '../src/application/storage/yearlyArchive';

const silentLogger = { warn: () => {} };

test('archiveExpiredOwnData skips applyRetentionRollup when yearly archive persist fails', async () => {
  const synced = new Map<string, string>();
  const warnings: string[] = [];
  const oldSec = Math.floor(new Date(2024, 5, 10, 9, 0).getTime() / 1000);
  const api = {
    loadSyncedData: async (k?: string) => synced.get(k || '') ?? null,
    persistDataSynced: async (_data: string, key?: string) => {
      if (key?.startsWith(STORAGE_KEYS.ARCHIVE_KEY_PREFIX)) {
        throw new Error('disk full');
      }
      synced.set(key || '', _data);
    },
  } as unknown as PluginAPIType;

  const rt = createHostRuntime(api, { warn: (msg) => warnings.push(msg) });
  rt.deviceId = 'dev1';
  rt.config = { ...DEFAULT_CONFIG, retentionMonths: 12 };
  rt.ownBlob.sessions = [[oldSec, 1800, 'tOld', 'p1', 0]];
  rt.ownBlob.completions = [[oldSec + 1800, 'tOld', 'p1', 1800_000, 1800_000, oldSec]];
  rt.ownBlob.reschedules = [[oldSec, 'tOld', 'p1', '2024-06-09', '2024-06-10']];
  rt.ownBlob.recurringEvents = [['2024-06-10', 'rc1', 0]];
  rt.ownBlob.dailyGoals = { '2024-06-10': 240 };
  rt.ownBlob.planSnapshots = { '2024-06-10': ['tOld'] };

  const archived = await archiveExpiredOwnData(rt, new Date(2026, 11, 27).getTime());
  assert.equal(archived, 0);
  assert.equal(rt.ownBlob.sessions.length, 1);
  assert.equal(Object.keys(rt.ownBlob.summaries).length, 0);
  // Verify all 5 telemetry fields are restored on persist failure
  assert.equal(rt.ownBlob.completions?.length, 1);
  assert.equal(rt.ownBlob.reschedules?.length, 1);
  assert.equal(rt.ownBlob.recurringEvents?.length, 1);
  assert.deepEqual(rt.ownBlob.dailyGoals, { '2024-06-10': 240 });
  assert.deepEqual(rt.ownBlob.planSnapshots, { '2024-06-10': ['tOld'] });
  assert.ok(warnings.some((w) => w.includes('yearly archive persist failed')));
});

test('archiveExpiredOwnData persists yearly archive and rolls up when persist succeeds', async () => {
  const synced = new Map<string, string>();
  const oldSec = Math.floor(new Date(2024, 5, 10, 9, 0).getTime() / 1000);
  const api = {
    loadSyncedData: async (k?: string) => synced.get(k || '') ?? null,
    persistDataSynced: async (data: string, key?: string) => {
      synced.set(key || '', data);
    },
  } as unknown as PluginAPIType;

  const rt = createHostRuntime(api, silentLogger);
  rt.deviceId = 'dev1';
  rt.config = { ...DEFAULT_CONFIG, retentionMonths: 12 };
  rt.ownBlob.sessions = [[oldSec, 1800, 'tOld', 'p1', 0]];

  const count = await archiveExpiredOwnData(rt, new Date(2026, 11, 27).getTime());
  assert.equal(count, 1);
  assert.ok(synced.get(archiveKey('dev1', '2024'))?.startsWith('deflate1:'));
  assert.equal(rt.ownBlob.sessions.length, 0);
  assert.equal(rt.ownBlob.summaries['2024-06']?.workSec, 1800);
});

test('messageRouter importBackup merges longer archived note without clobbering existing note', async () => {
  const synced = new Map<string, string>();
  const secrets = new Map<string, string>();
  const handlers: Array<(msg: unknown) => Promise<unknown>> = [];
  const api = {
    persistDataSynced: async (data: string, key?: string) => {
      synced.set(key || '', data);
    },
    loadSyncedData: async (key?: string) => synced.get(key || '') ?? null,
    listSyncedDataKeys: async (prefix?: string) =>
      Array.from(synced.keys()).filter((k) => !prefix || k.startsWith(prefix)),
    getSecret: async (k: string) => secrets.get(k) ?? null,
    setSecret: async (k: string, v: string) => {
      secrets.set(k, v);
    },
    onMessage: (cb: (msg: unknown) => Promise<unknown>) => {
      handlers.push(cb);
    },
    getTasks: async () => [],
    getArchivedTasks: async () => [],
    getAllTags: async () => [],
    getAllProjects: async () => [],
    getAppState: async () => ({ simpleCounters: {}, taskRepeatCfgs: {} }),
    showSnack: () => {},
  } as unknown as PluginAPIType;

  const rt = createHostRuntime(api, silentLogger);
  rt.deviceId = 'dev1';
  rt.initialized = true;
  rt.dayContext = { todayStr: formatDayKey(Date.now(), 0), startOfNextDayDiffMs: 0 };
  rt.notesLoaded = true;
  rt.prefs = { ...rt.prefs, notesCompressionMode: 'always' };
  synced.set(STORAGE_KEYS.PREFS_KEY, JSON.stringify(rt.prefs));
  rt.ownArchiveNotes = { tKeep: 'Very long archived note that must survive', tGrow: 'short' };
  rt.ownRecentNotes = { tRecent: 'Recent existing note' };
  const nowSec = Math.floor(Date.now() / 1000) - 3600;
  rt.ownBlob.sessions = [
    [nowSec, 1200, 'tKeep', 'p1', 0],
    [nowSec - 1800, 600, 'tGrow', 'p1', 0],
    [nowSec - 3600, 600, 'tNew', 'p1', 0],
    [nowSec - 5400, 600, 'tRecent', 'p1', 0],
  ];
  registerMessageRouter(rt);
  assert.equal(handlers.length, 1);

  const res = (await handlers[0]({
    type: 'importBackup',
    payload: {
      schema: 1,
      exportedAt: '2026-12-27T00:00:00.000Z',
      pluginVersion: '0.2.0',
      sessions: [],
      summaries: {},
      taskTitles: {},
      projectTitles: {},
      taskNotes: {
        tKeep: 'tiny',
        tGrow: 'much longer backup note replacing short',
        tNew: 'imported note',
      },
    },
  })) as { ok: boolean };
  assert.equal(res.ok, true);
  assert.equal(rt.ownArchiveNotes.tKeep, 'Very long archived note that must survive');
  assert.equal(rt.ownArchiveNotes.tGrow, 'much longer backup note replacing short');
  assert.equal(rt.ownArchiveNotes.tNew, 'imported note');
  assert.equal(rt.ownArchiveNotes.tRecent, 'Recent existing note');
});

test('hooks, notesSync, and heartbeat edge branches handle unload, errors, and concurrent loads', async () => {
  const listeners = new Map<string, Array<(payload: unknown) => unknown>>();
  let unloadCb: (() => void) | null = null;
  const warnings: string[] = [];
  const synced = new Map<string, string>();
  const api = {
    Hooks: {
      ACTION: 'ACTION',
      TASK_COMPLETE: 'TASK_COMPLETE',
      TASK_DELETE: 'TASK_DELETE',
      CURRENT_TASK_CHANGE: 'CURRENT_TASK_CHANGE',
      DAY_CHANGE: 'DAY_CHANGE',
      PERSISTED_DATA_CHANGED: 'PERSISTED_DATA_CHANGED',
    },
    persistDataSynced: async () => {
      throw new Error('write failed');
    },
    loadSyncedData: async (k?: string) => synced.get(k || '') ?? null,
    getSecret: async () => null,
    setSecret: async () => {},
    registerHook: (hook: string, cb: (payload: unknown) => unknown) => {
      const list = listeners.get(hook) || [];
      list.push(cb);
      listeners.set(hook, list);
    },
    onUnload: (cb: () => void) => {
      unloadCb = cb;
    },
    getTasks: async () => [],
    getArchivedTasks: async () => [],
    getAllTags: async () => [],
    getAppState: async () => ({ simpleCounters: {}, taskRepeatCfgs: {} }),
    getDayContext: async () => ({ todayStr: '2026-12-28', startOfNextDayDiffMs: 0 }),
    getConfig: async () => DEFAULT_CONFIG,
  } as unknown as PluginAPIType;

  const rt = createHostRuntime(api, { warn: (m) => warnings.push(m) });
  rt.deviceId = 'dev1';
  rt.initialized = true;
  rt.powerPrefs = { ...createPowerPreset('full', false), deferMaintenanceToUiOpen: true };

  registerCoreHooks(rt);
  registerActionHookIfNeeded(rt);
  registerTaskEventHooksIfNeeded(rt);

  // DAY_CHANGE with deferMaintenanceToUiOpen updates dayContext without failing
  await listeners.get('DAY_CHANGE')?.[0]({ todayStr: '2026-12-28' });
  assert.equal(rt.dayContext.todayStr, '2026-12-28');

  // PERSISTED_DATA_CHANGED invalidates remote cache
  rt.remoteStoreDirty = false;
  await listeners.get('PERSISTED_DATA_CHANGED')?.[0]({});
  assert.equal(rt.remoteStoreDirty, true);

  // Unload without active session cleanly returns
  assert.ok(unloadCb);
  (unloadCb as () => void)();

  // Concurrent ensureNotesLoaded shares single promise
  await Promise.all([ensureNotesLoaded(rt), ensureNotesLoaded(rt)]);
  assert.equal(rt.notesLoaded, true);

  // Persist failure logs warnings for both recent & archive notes
  rt.ownRecentNotes = { t1: 'recent' };
  rt.ownArchiveNotes = { t2: 'archive' };
  await enqueuePersistRecentNotes(rt);
  await enqueuePersistArchiveNotes(rt);
  assert.ok(warnings.some((w) => w.includes('recent notes persist failed')));
  assert.ok(warnings.some((w) => w.includes('archive notes persist failed')));

  // Heartbeat restarts cleanly when interval changes
  rt.powerPrefs = { ...createPowerPreset('full', false), heartbeatMinutes: 5 };
  rt.ownBlob.activeSession = {
    taskId: 't1',
    taskTitle: 'Work',
    projectId: '',
    projectTitle: '',
    startMs: Date.now(),
    startTimeSpentMs: 0,
    lastHeartbeatMs: Date.now(),
    dayKey: '2026-12-28',
  };
  syncHeartbeatTimer(rt);
  assert.equal(rt.activeHeartbeatIntervalMs, 5 * 60 * 1000);
  rt.powerPrefs.heartbeatMinutes = 10;
  syncHeartbeatTimer(rt);
  assert.equal(rt.activeHeartbeatIntervalMs, 10 * 60 * 1000);
  rt.ownBlob.activeSession = null;
  syncHeartbeatTimer(rt);
  assert.equal(rt.heartbeatTimer, null);
});
