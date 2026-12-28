import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import { DEFAULT_CONFIG, STORAGE_KEYS } from '../src/domain/types';
import { createPowerPreset } from '../src/domain/config';
import {
  createHostRuntime,
  flushPersistOwnBlob,
  refreshDayContext,
  runSelfPersist,
  seedKnownTaskDueDays,
} from '../src/entrypoints/host/hostState';
import {
  registerActionHookIfNeeded,
  registerCoreHooks,
  registerTaskEventHooksIfNeeded,
} from '../src/entrypoints/host/hooks';
import {
  persistLocalCheckpoint,
  syncHeartbeatTimer,
} from '../src/entrypoints/host/heartbeat';
import {
  enqueuePersistArchiveNotes,
  enqueuePersistRecentNotes,
  runNotesRollup,
} from '../src/entrypoints/host/notesSync';
import { buildHostSnapshot, runMaintenance } from '../src/entrypoints/host/maintenance';

const silentLogger = { warn: () => {} };

test('manifest.json declares setCounter permission and taskComplete/taskDelete/taskUpdate hooks', () => {
  const manifestPath = path.resolve(process.cwd(), 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    permissions: string[];
    hooks: string[];
  };
  assert.ok(manifest.permissions.includes('setCounter'));
  assert.ok(manifest.hooks.includes('taskComplete'));
  assert.ok(manifest.hooks.includes('taskDelete'));
  assert.ok(manifest.hooks.includes('taskUpdate'));
});

test('non-recurring reschedule tracking uses knownTaskDueDays and cleans up on complete/delete/clear', () => {
  const listeners = new Map<string, Array<(payload: unknown) => unknown>>();
  const api = {
    Hooks: {
      ACTION: 'ACTION',
      TASK_COMPLETE: 'TASK_COMPLETE',
      TASK_DELETE: 'TASK_DELETE',
      CURRENT_TASK_CHANGE: 'CURRENT_TASK_CHANGE',
      DAY_CHANGE: 'DAY_CHANGE',
      PERSISTED_DATA_CHANGED: 'PERSISTED_DATA_CHANGED',
    },
    registerHook: (hook: string, cb: (payload: unknown) => unknown) => {
      const list = listeners.get(hook) || [];
      list.push(cb);
      listeners.set(hook, list);
    },
    persistDataSynced: async () => {},
    loadSyncedData: async () => null,
    getSecret: async () => null,
    setSecret: async () => {},
  } as unknown as PluginAPIType;

  const rt = createHostRuntime(api, silentLogger);
  rt.deviceId = 'dev1';
  rt.initialized = true;
  rt.dayContext = { todayStr: '2026-12-27', startOfNextDayDiffMs: 0 };
  rt.powerPrefs = createPowerPreset('full', false);

  seedKnownTaskDueDays(rt, [
    { id: 'tReg', dueDay: '2026-12-27' },
    { id: 'tDel', dueDay: '2026-12-27' },
    { id: 'tClear', dueDay: '2026-12-27' },
    { id: 'tNoDue', dueDay: null },
  ]);
  assert.equal(rt.knownTaskDueDays.size, 3);

  registerCoreHooks(rt);
  registerActionHookIfNeeded(rt);
  registerTaskEventHooksIfNeeded(rt);

  const actionHook = listeners.get('ACTION')![0];
  // Move regular task forward -> records reschedule and updates map
  actionHook({ action: { type: '[Task] Update', task: { id: 'tReg', projectId: 'p1', changes: { dueDay: '2026-12-29' } } } });
  assert.equal(rt.ownBlob.reschedules?.length, 1);
  assert.equal(rt.knownTaskDueDays.get('tReg'), '2026-12-29');

  // Clearing dueDay removes entry without recording reschedule
  actionHook({ action: { type: '[Task] Update', task: { id: 'tClear', projectId: 'p1', changes: { dueDay: null } } } });
  assert.equal(rt.knownTaskDueDays.has('tClear'), false);

  // Completing or deleting cleans up knownTaskDueDays
  listeners.get('TASK_COMPLETE')![0]({ task: { id: 'tReg', title: 'Done', projectId: 'p1' } });
  assert.equal(rt.knownTaskDueDays.has('tReg'), false);

  listeners.get('TASK_DELETE')![0]({ taskId: 'tDel' });
  assert.equal(rt.knownTaskDueDays.has('tDel'), false);
});

test('DAY_CHANGE refreshes dayContext without triggering maintenance writes', async () => {
  const listeners = new Map<string, Array<(payload: unknown) => unknown>>();
  let persistCalls = 0;
  let dayCtxCalls = 0;
  const api = {
    Hooks: {
      ACTION: 'ACTION',
      TASK_COMPLETE: 'TASK_COMPLETE',
      TASK_DELETE: 'TASK_DELETE',
      CURRENT_TASK_CHANGE: 'CURRENT_TASK_CHANGE',
      DAY_CHANGE: 'DAY_CHANGE',
      PERSISTED_DATA_CHANGED: 'PERSISTED_DATA_CHANGED',
    },
    registerHook: (hook: string, cb: (payload: unknown) => unknown) => {
      const list = listeners.get(hook) || [];
      list.push(cb);
      listeners.set(hook, list);
    },
    persistDataSynced: async () => {
      persistCalls += 1;
    },
    loadSyncedData: async () => null,
    getDayContext: async () => {
      dayCtxCalls += 1;
      return { todayStr: '2026-12-28', startOfNextDayDiffMs: 0 };
    },
    getTasks: async () => {
      throw new Error('maintenance should not run on DAY_CHANGE');
    },
    getArchivedTasks: async () => [],
    getAllTags: async () => [],
    getAppState: async () => ({}),
  } as unknown as PluginAPIType;

  const rt = createHostRuntime(api, silentLogger);
  rt.deviceId = 'dev1';
  rt.initialized = true;
  rt.powerPrefs = { ...createPowerPreset('full', false), deferMaintenanceToUiOpen: false };
  registerCoreHooks(rt);

  await listeners.get('DAY_CHANGE')![0]({ todayStr: '2026-12-28' });
  assert.equal(rt.dayContext.todayStr, '2026-12-28');
  assert.equal(dayCtxCalls, 1);
  assert.equal(persistCalls, 0);
});

test('persist failure returns false, keeps daily gates unadvanced, and does not poison saveQueue', async () => {
  let failWrites = true;
  const synced = new Map<string, string>();
  const secrets = new Map<string, string>();
  const api = {
    persistDataSynced: async (data: string, key?: string) => {
      if (failWrites) throw new Error('network error');
      synced.set(key || '', data);
    },
    loadSyncedData: async (k?: string) => synced.get(k || '') ?? null,
    getSecret: async (k: string) => secrets.get(k) ?? null,
    setSecret: async (k: string, v: string) => {
      secrets.set(k, v);
    },
    getTasks: async () => [],
    getArchivedTasks: async () => [],
    getAllTags: async () => [],
    getAppState: async () => ({ simpleCounters: {}, taskRepeatCfgs: {} }),
  } as unknown as PluginAPIType;

  const rt = createHostRuntime(api, silentLogger);
  rt.deviceId = 'dev1';
  rt.dayContext = { todayStr: '2026-12-27', startOfNextDayDiffMs: 0 };
  rt.notesLoaded = true;
  rt.ownBlob.sessions = [[Math.floor(Date.now() / 1000) - 3600, 1200, 't1', 'p1', 0]];
  rt.ownBlob.taskTitles.t1 = 'Dirty';
  rt.ownRecentNotes = { t1: 'Recent' };
  rt.ownArchiveNotes = { t2: 'Archive' };

  assert.equal(await flushPersistOwnBlob(rt), false);
  assert.equal(await enqueuePersistRecentNotes(rt), false);
  assert.equal(await enqueuePersistArchiveNotes(rt), false);

  assert.equal(await runNotesRollup(rt, true), false);
  assert.equal(rt.lastNotesRollupDay, null);

  await runMaintenance(rt, true);
  assert.equal(rt.lastMaintDay, null);
  assert.equal(secrets.get(STORAGE_KEYS.LAST_MAINT_DAY_KEY), undefined);

  // Subsequent writes succeed once error clears (saveQueue not poisoned)
  failWrites = false;
  assert.equal(await flushPersistOwnBlob(rt), true);
  await runMaintenance(rt, true);
  assert.equal(rt.lastMaintDay, '2026-12-27');
});

test('PERSISTED_DATA_CHANGED suppresses self-persists and buildHostSnapshot respects cooldown', async () => {
  const listeners = new Map<string, Array<(payload: unknown) => unknown>>();
  let prefsLoads = 0;
  let taskLoads = 0;
  const api = {
    Hooks: {
      ACTION: 'ACTION',
      TASK_COMPLETE: 'TASK_COMPLETE',
      TASK_DELETE: 'TASK_DELETE',
      CURRENT_TASK_CHANGE: 'CURRENT_TASK_CHANGE',
      DAY_CHANGE: 'DAY_CHANGE',
      PERSISTED_DATA_CHANGED: 'PERSISTED_DATA_CHANGED',
    },
    registerHook: (hook: string, cb: (payload: unknown) => unknown) => {
      const list = listeners.get(hook) || [];
      list.push(cb);
      listeners.set(hook, list);
    },
    persistDataSynced: async () => {},
    loadSyncedData: async (k?: string) => {
      if (k === STORAGE_KEYS.PREFS_KEY) prefsLoads += 1;
      return null;
    },
    listSyncedDataKeys: async () => [],
    getSecret: async () => null,
    setSecret: async () => {},
    getConfig: async () => DEFAULT_CONFIG,
    getDayContext: async () => ({ todayStr: '2026-12-27', startOfNextDayDiffMs: 0 }),
    getTasks: async () => {
      taskLoads += 1;
      return [];
    },
    getArchivedTasks: async () => [],
    getAllTags: async () => [],
    getAllProjects: async () => [],
    getAppState: async () => ({ simpleCounters: {}, taskRepeatCfgs: {} }),
  } as unknown as PluginAPIType;

  const rt = createHostRuntime(api, silentLogger);
  rt.deviceId = 'dev1';
  rt.initialized = true;
  rt.mergedStoreDirty = false;
  registerCoreHooks(rt);

  const onChanged = listeners.get('PERSISTED_DATA_CHANGED')![0];
  await runSelfPersist(rt, async () => {
    await onChanged({});
    assert.equal(rt.mergedStoreDirty, false);
    assert.equal(prefsLoads, 0);
  });
  assert.equal(rt.pendingSelfPersists, 0);

  // Outside self-persist, invalidates & reloads prefs
  await onChanged({});
  assert.equal(rt.mergedStoreDirty, true);
  assert.equal(prefsLoads, 1);

  // Foreground buildHostSnapshot cooldown skips redundant runMaintenance within 10s
  await buildHostSnapshot(rt, false);
  const loadsAfterFirst = taskLoads;
  await buildHostSnapshot(rt, false);
  assert.equal(taskLoads, loadsAfterFirst);
});

test('hasLocalCheckpoint skips redundant checkpoint clears and TASK_UPDATE tracks reschedules without double-counting', async () => {
  const listeners = new Map<string, Array<(payload: unknown) => unknown>>();
  const secretWrites: Array<{ k: string; v: string }> = [];
  const api = {
    Hooks: {
      ACTION: 'ACTION',
      TASK_COMPLETE: 'TASK_COMPLETE',
      TASK_DELETE: 'TASK_DELETE',
      TASK_UPDATE: 'TASK_UPDATE',
      CURRENT_TASK_CHANGE: 'CURRENT_TASK_CHANGE',
      DAY_CHANGE: 'DAY_CHANGE',
      PERSISTED_DATA_CHANGED: 'PERSISTED_DATA_CHANGED',
    },
    registerHook: (hook: string, cb: (payload: unknown) => unknown) => {
      const list = listeners.get(hook) || [];
      list.push(cb);
      listeners.set(hook, list);
    },
    persistDataSynced: async () => {},
    loadSyncedData: async () => null,
    getSecret: async () => null,
    setSecret: async (k: string, v: string) => {
      secretWrites.push({ k, v });
    },
  } as unknown as PluginAPIType;

  const rt = createHostRuntime(api, silentLogger);
  rt.deviceId = 'dev1';
  rt.initialized = true;
  rt.dayContext = { todayStr: '2026-12-27', startOfNextDayDiffMs: 0 };
  rt.powerPrefs = { ...createPowerPreset('full', false), enableActionHook: false, localOnlyHeartbeat: true };

  // No checkpoint was ever written -> syncHeartbeatTimer must NOT write ''
  syncHeartbeatTimer(rt);
  assert.equal(secretWrites.length, 0);

  // Saving an active checkpoint flips hasLocalCheckpoint = true, clearing writes '' once then stops
  rt.ownBlob.activeSession = {
    taskId: 't1',
    taskTitle: 'Work',
    projectId: '',
    projectTitle: '',
    startMs: Date.now(),
    startTimeSpentMs: 0,
    lastHeartbeatMs: Date.now(),
    dayKey: '2026-12-27',
  };
  await persistLocalCheckpoint(rt);
  assert.equal(rt.hasLocalCheckpoint, true);
  assert.equal(secretWrites.length, 1);

  rt.ownBlob.activeSession = null;
  await persistLocalCheckpoint(rt);
  assert.equal(rt.hasLocalCheckpoint, false);
  assert.equal(secretWrites.length, 2);
  assert.equal(secretWrites[1].v, '');

  syncHeartbeatTimer(rt);
  assert.equal(secretWrites.length, 2);

  // TASK_UPDATE tracks reschedule even when enableActionHook is false, and ACTION does not double-count
  seedKnownTaskDueDays(rt, [{ id: 'tLow', dueDay: '2026-12-27' }]);
  registerTaskEventHooksIfNeeded(rt);
  listeners.get('TASK_UPDATE')![0]({ taskId: 'tLow', changes: { dueDay: '2026-12-30' } });
  assert.equal(rt.ownBlob.reschedules?.length, 1);
  assert.equal(rt.knownTaskDueDays.get('tLow'), '2026-12-30');

  rt.powerPrefs.enableActionHook = true;
  registerActionHookIfNeeded(rt);
  listeners.get('ACTION')![0]({ action: { type: '[Task] Update', task: { id: 'tLow', changes: { dueDay: '2026-12-30' } } } });
  assert.equal(rt.ownBlob.reschedules?.length, 1);
});

test('refreshDayContext falls back to 0 when startOfNextDayDiffMs is NaN or Infinity', async () => {
  for (const badDiff of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const api = {
      getDayContext: async () => ({ todayStr: '2026-12-28', startOfNextDayDiffMs: badDiff }),
    } as unknown as PluginAPIType;
    const rt = createHostRuntime(api, silentLogger);
    await refreshDayContext(rt);
    assert.equal(rt.dayContext.todayStr, '2026-12-28');
    assert.equal(rt.dayContext.startOfNextDayDiffMs, 0);
  }
});
