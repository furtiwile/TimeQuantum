import assert from 'node:assert/strict';
import test from 'node:test';
import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import { STORAGE_KEYS } from '../src/domain/types';
import { createPowerPreset } from '../src/domain/config';
import { formatDayKey } from '../src/domain/time';
import {
  createHostRuntime,
  enqueuePersistOwnBlob,
  flushPersistOwnBlob,
} from '../src/entrypoints/host/hostState';
import {
  applyLocalCheckpointIfNewer,
  persistLocalCheckpoint,
  stopHeartbeatTimer,
  syncHeartbeatTimer,
} from '../src/entrypoints/host/heartbeat';
import {
  registerActionHookIfNeeded,
  registerCoreHooks,
  registerTaskEventHooksIfNeeded,
} from '../src/entrypoints/host/hooks';
import {
  maybePromptAutoMonthlyBackup,
  performDeviceMonthlyBackup,
  runMaintenance,
  syncHabitsSnapshot,
  syncTelemetrySnapshot,
} from '../src/entrypoints/host/maintenance';
import {
  ensureNotesLoaded,
  runNotesRollup,
  syncNotesAndParentsSnapshot,
} from '../src/entrypoints/host/notesSync';
import {
  refreshConfig,
  refreshDayContext,
  refreshPrefs,
  refreshProjectTitles,
} from '../src/entrypoints/host/hostState';
import { RECURRING_OUTCOME, SESSION_KIND } from '../src/domain/types';

function createMockPluginApi() {
  const synced = new Map<string, string>();
  const secrets = new Map<string, string>();
  const registered: Array<string> = [];
  let persistCalls = 0;
  let getTasksCalls = 0;
  let getArchivedCalls = 0;
  let loadNotesCalls = 0;

  const api = {
    Hooks: {
      ACTION: 'ACTION',
      TASK_COMPLETE: 'TASK_COMPLETE',
      TASK_DELETE: 'TASK_DELETE',
      CURRENT_TASK_CHANGE: 'CURRENT_TASK_CHANGE',
      DAY_CHANGE: 'DAY_CHANGE',
      PERSISTED_DATA_CHANGED: 'PERSISTED_DATA_CHANGED',
    },
    persistDataSynced: async (dataStr: string, key?: string) => {
      persistCalls += 1;
      synced.set(key || '__default__', dataStr);
    },
    loadSyncedData: async (key?: string) => {
      if (key?.startsWith(STORAGE_KEYS.NOTES_KEY_PREFIX)) loadNotesCalls += 1;
      return synced.get(key || '__default__') ?? null;
    },
    listSyncedDataKeys: async (prefix?: string) =>
      Array.from(synced.keys()).filter((k) => !prefix || k.startsWith(prefix)),
    getSecret: async (key: string) => secrets.get(key) ?? null,
    setSecret: async (key: string, value: string) => {
      secrets.set(key, value);
    },
    registerHook: (hook: string) => {
      registered.push(hook);
    },
    getTasks: async () => {
      getTasksCalls += 1;
      return [];
    },
    getArchivedTasks: async () => {
      getArchivedCalls += 1;
      return [];
    },
    getAllTags: async () => [],
    getAppState: async () => ({ simpleCounters: {}, taskRepeatCfgs: {} }),
    showSnack: () => {},
  } as unknown as PluginAPIType;

  return {
    api,
    synced,
    secrets,
    registered,
    counts: () => ({ persistCalls, getTasksCalls, getArchivedCalls, loadNotesCalls }),
  };
}

const silentLogger = { warn: () => {} };

test('local checkpoint saves only active session without syncing ownBlob and restores newer timestamp', async () => {
  const mock = createMockPluginApi();
  const rt = createHostRuntime(mock.api, silentLogger);
  rt.deviceId = 'dev1';
  rt.ownBlob.activeSession = {
    taskId: 't1',
    taskTitle: 'Deep work',
    projectId: 'p1',
    projectTitle: 'Core',
    startMs: 1_000_000,
    startTimeSpentMs: 0,
    lastHeartbeatMs: 1_060_000,
    dayKey: '2026-12-24',
  };

  await persistLocalCheckpoint(rt);
  assert.equal(mock.counts().persistCalls, 0);
  const raw = mock.secrets.get(STORAGE_KEYS.ACTIVE_CHECKPOINT_KEY);
  assert.ok(raw && raw.includes('t1'));

  // Newer checkpoint for same task advances lastHeartbeatMs
  mock.secrets.set(
    STORAGE_KEYS.ACTIVE_CHECKPOINT_KEY,
    JSON.stringify({ taskId: 't1', lastHeartbeatMs: 1_600_000 }),
  );
  await applyLocalCheckpointIfNewer(rt);
  assert.equal(rt.ownBlob.activeSession.lastHeartbeatMs, 1_600_000);

  // Checkpoint for a different task or malformed JSON is ignored
  mock.secrets.set(
    STORAGE_KEYS.ACTIVE_CHECKPOINT_KEY,
    JSON.stringify({ taskId: 'other', lastHeartbeatMs: 9_999_999 }),
  );
  await applyLocalCheckpointIfNewer(rt);
  assert.equal(rt.ownBlob.activeSession.lastHeartbeatMs, 1_600_000);

  mock.secrets.set(STORAGE_KEYS.ACTIVE_CHECKPOINT_KEY, '{broken');
  await applyLocalCheckpointIfNewer(rt);
  assert.equal(rt.ownBlob.activeSession.lastHeartbeatMs, 1_600_000);

  // Clearing activeSession clears the local checkpoint
  rt.ownBlob.activeSession = null;
  await persistLocalCheckpoint(rt);
  assert.equal(mock.secrets.get(STORAGE_KEYS.ACTIVE_CHECKPOINT_KEY), '');
});

test('enqueuePersistOwnBlob coalesces rapid writes and flushPersistOwnBlob resolves all waiters', async () => {
  const mock = createMockPluginApi();
  const rt = createHostRuntime(mock.api, silentLogger);
  rt.deviceId = 'dev1';

  const p1 = enqueuePersistOwnBlob(rt);
  rt.ownBlob.taskTitles.t1 = 'First';
  const p2 = enqueuePersistOwnBlob(rt);
  rt.ownBlob.taskTitles.t1 = 'Final';

  // Nothing persisted synchronously before flush/timer
  assert.equal(mock.counts().persistCalls, 0);

  await flushPersistOwnBlob(rt);
  await Promise.all([p1, p2]);

  assert.equal(mock.counts().persistCalls, 1);
  const saved = JSON.parse(mock.synced.get(`${STORAGE_KEYS.DEVICE_KEY_PREFIX}dev1`) || '{}');
  assert.equal(saved.taskTitles.t1, 'Final');

  // Calling flushPersistOwnBlob again with identical serialized blob is a no-op
  await flushPersistOwnBlob(rt);
  assert.equal(mock.counts().persistCalls, 1);
});

test('conditional hook registration skips disabled hooks and registers enabled hooks once', () => {
  const mock = createMockPluginApi();
  const rt = createHostRuntime(mock.api, silentLogger);
  rt.powerPrefs = createPowerPreset('ultra', true);

  registerActionHookIfNeeded(rt);
  registerTaskEventHooksIfNeeded(rt);
  assert.deepEqual(mock.registered, []);
  assert.equal(rt.registeredHooks.actionHook, false);
  assert.equal(rt.registeredHooks.taskEventHooks, false);

  rt.powerPrefs.enableActionHook = true;
  rt.powerPrefs.enableTaskEventHooks = true;
  registerActionHookIfNeeded(rt);
  registerActionHookIfNeeded(rt);
  registerTaskEventHooksIfNeeded(rt);
  registerTaskEventHooksIfNeeded(rt);

  assert.deepEqual(mock.registered, ['ACTION', 'TASK_COMPLETE', 'TASK_DELETE']);
  assert.equal(rt.registeredHooks.actionHook, true);
  assert.equal(rt.registeredHooks.taskEventHooks, true);
});

test('runMaintenance respects once-per-day gate and skips notes when syncNotesOnDevice is false', async () => {
  const mock = createMockPluginApi();
  const rt = createHostRuntime(mock.api, silentLogger);
  rt.deviceId = 'dev1';
  rt.dayContext = { todayStr: '2026-12-24', startOfNextDayDiffMs: 0 };
  rt.powerPrefs = { ...createPowerPreset('balanced', true), syncNotesOnDevice: false };

  await runMaintenance(rt, false);
  const afterFirst = mock.counts();
  assert.equal(afterFirst.getTasksCalls, 1);
  assert.equal(afterFirst.getArchivedCalls, 1);
  assert.equal(afterFirst.loadNotesCalls, 0);
  assert.equal(rt.lastMaintDay, '2026-12-24');

  // Same day without force skips fetching completely
  await runMaintenance(rt, false);
  assert.equal(mock.counts().getTasksCalls, 1);

  // Forced run or new day executes again
  await runMaintenance(rt, true);
  assert.equal(mock.counts().getTasksCalls, 2);
});

test('formatDayKey hourly cache stays accurate across midnight boundaries', () => {
  const late = new Date(2026, 11, 24, 23, 59, 59, 999).getTime();
  const early = new Date(2026, 11, 25, 0, 0, 0, 1).getTime();
  assert.equal(formatDayKey(late, 0), '2026-12-24');
  assert.equal(formatDayKey(early, 0), '2026-12-25');
  assert.equal(formatDayKey(new Date(2026, 11, 24, 14, 10).getTime(), 0), '2026-12-24');
  assert.equal(formatDayKey(new Date(2026, 11, 24, 14, 55).getTime(), 0), '2026-12-24');
});

test('notesSync loads, syncs parent metadata/notes, and rolls up with once-per-day gate', async () => {
  const mock = createMockPluginApi();
  const rt = createHostRuntime(mock.api, silentLogger);
  rt.deviceId = 'dev1';
  rt.dayContext = { todayStr: '2026-12-24', startOfNextDayDiffMs: 0 };
  rt.ownBlob.sessions.push([Math.floor(Date.now() / 1000) - 3600, 1800, 'sub1', 'p1', SESSION_KIND.WORK]);

  await ensureNotesLoaded(rt);
  assert.equal(rt.notesLoaded, true);
  rt.ownRecentNotes.unused_task = 'Should be pruned';

  const syncRes = await syncNotesAndParentsSnapshot(
    rt,
    [
      { id: 'parent1', title: 'Parent Project Task' },
      { id: 'sub1', title: 'Subtask', parentId: 'parent1', notes: 'Detailed subtask note' },
    ] as never,
    [],
    true,
  );
  assert.equal(syncRes.blobChanged, true);
  assert.equal(syncRes.notesChanged, true);
  assert.equal(rt.ownBlob.taskParents?.sub1, 'parent1');
  assert.equal(rt.ownBlob.taskTitles.parent1, 'Parent Project Task');
  assert.equal(rt.ownRecentNotes.sub1, 'Detailed subtask note');

  const firstRollup = await runNotesRollup(rt, false);
  assert.equal(firstRollup, true);
  assert.equal(rt.ownRecentNotes.unused_task, undefined);
  assert.equal(rt.lastNotesRollupDay, '2026-12-24');

  const skippedRollup = await runNotesRollup(rt, false);
  assert.equal(skippedRollup, false);
});

test('hook callbacks record reschedules, task completions, recurring skips, and unload checkpoints', async () => {
  const listeners = new Map<string, Array<(payload: unknown) => unknown>>();
  let unloadCb: (() => void) | null = null;
  const mock = createMockPluginApi();
  const api = {
    ...mock.api,
    registerHook: (hook: string, cb: (payload: unknown) => unknown) => {
      const list = listeners.get(hook) || [];
      list.push(cb);
      listeners.set(hook, list);
    },
    onUnload: (cb: () => void) => {
      unloadCb = cb;
    },
    getAllProjects: async () => [{ id: 'pNew', title: 'New Project' }],
  } as unknown as PluginAPIType;

  const rt = createHostRuntime(api, silentLogger);
  rt.deviceId = 'dev1';
  rt.initialized = true;
  rt.dayContext = { todayStr: '2026-12-24', startOfNextDayDiffMs: 0 };
  rt.powerPrefs = createPowerPreset('full', false);
  rt.powerPrefs.localOnlyHeartbeat = true;
  rt.ownBlob.pendingRecurring = {
    tRec: { taskId: 'tRec', repeatCfgId: 'r1', dueDay: '2026-12-24', title: 'Standup' },
  };

  registerCoreHooks(rt);
  registerActionHookIfNeeded(rt);
  registerTaskEventHooksIfNeeded(rt);

  // Reschedule via ACTION hook
  listeners.get('ACTION')?.[0]({
    action: { type: '[Task] Update', task: { id: 'tRec', projectId: 'p1', changes: { dueDay: '2026-12-25' } } },
  });
  assert.equal(rt.ownBlob.reschedules?.length, 1);

  // Complete recurring task via TASK_COMPLETE
  listeners.get('TASK_COMPLETE')?.[0]({
    task: { id: 'tDone', title: 'Finished', projectId: 'p1', repeatCfgId: 'rDone', dueDay: '2026-12-24' },
  });
  assert.equal(rt.ownBlob.completions?.length, 1);
  assert.ok(rt.ownBlob.recurringEvents?.some((e) => e[1] === 'rDone' && e[2] === RECURRING_OUTCOME.DONE));

  // Delete pending recurring task via TASK_DELETE -> SKIPPED
  listeners.get('TASK_DELETE')?.[0]({ taskId: 'tRec' });
  assert.ok(rt.ownBlob.recurringEvents?.some((e) => e[1] === 'r1' && e[2] === RECURRING_OUTCOME.SKIPPED));
  assert.equal(rt.ownBlob.pendingRecurring?.tRec, undefined);

  // Current task change loads missing project title and starts active session
  await listeners.get('CURRENT_TASK_CHANGE')?.[0]({
    previous: null,
    current: { id: 'tActive', title: 'Coding', projectId: 'pNew', timeSpent: 0 },
  });
  assert.equal(rt.projectTitles.pNew, 'New Project');
  assert.equal(rt.ownBlob.activeSession?.taskId, 'tActive');

  // Unload stops timer, flushes persist timer, and writes local checkpoint
  assert.ok(unloadCb);
  (unloadCb as () => void)();
  stopHeartbeatTimer(rt);
  await flushPersistOwnBlob(rt);
  assert.ok(mock.secrets.get(STORAGE_KEYS.ACTIVE_CHECKPOINT_KEY)?.includes('tActive'));
});

test('heartbeat timer starts when active session exists and stops when cleared', () => {
  const mock = createMockPluginApi();
  const rt = createHostRuntime(mock.api, silentLogger);
  rt.deviceId = 'dev1';
  rt.initialized = true;
  rt.powerPrefs = { ...createPowerPreset('balanced', true), heartbeatMinutes: 5 };
  rt.ownBlob.activeSession = {
    taskId: 't1',
    taskTitle: 'Work',
    projectId: '',
    projectTitle: '',
    startMs: Date.now() - 60_000,
    startTimeSpentMs: 0,
    lastHeartbeatMs: Date.now() - 60_000,
    dayKey: '2026-12-24',
  };

  syncHeartbeatTimer(rt);
  assert.ok(rt.heartbeatTimer !== null);
  assert.equal(rt.activeHeartbeatIntervalMs, 5 * 60 * 1000);

  rt.ownBlob.activeSession = null;
  syncHeartbeatTimer(rt);
  assert.equal(rt.heartbeatTimer, null);
  assert.equal(rt.activeHeartbeatIntervalMs, 0);
});

test('maintenance handles monthly backup, prompt deduplication, habits merge, and hostState refresh fallbacks', async () => {
  const downloads: Array<{ name: string; data: string }> = [];
  const snacks: string[] = [];
  const mock = createMockPluginApi();
  const api = {
    ...mock.api,
    downloadFile: async (name: string, data: string) => {
      downloads.push({ name, data });
    },
    showSnack: (opts: { msg: string }) => {
      snacks.push(opts.msg);
    },
    getDayContext: async () => {
      throw new Error('offline');
    },
    getConfig: async () => {
      throw new Error('bad config');
    },
    getAllProjects: async () => [{ id: 'p1', title: 'Core' }],
  } as unknown as PluginAPIType;

  const rt = createHostRuntime(api, silentLogger);
  rt.deviceId = 'dev1';
  rt.config = { ...rt.config, autoMonthlyBackup: true };
  rt.dayContext = { todayStr: '2026-12-24', startOfNextDayDiffMs: 0 };
  rt.ownBlob.sessions.push([Math.floor(new Date(2026, 10, 15, 10, 0).getTime() / 1000), 1800, 't1', 'p1', SESSION_KIND.WORK]);

  await maybePromptAutoMonthlyBackup(rt);
  assert.equal(snacks.length, 1);
  // Same month prompt is not shown twice
  await maybePromptAutoMonthlyBackup(rt);
  assert.equal(snacks.length, 1);

  await performDeviceMonthlyBackup(rt, '2026-11');
  assert.equal(downloads.length, 1);
  assert.ok(downloads[0].name.includes('2026-11'));
  assert.equal(mock.secrets.get(`${STORAGE_KEYS.LAST_AUTO_BACKUP_KEY}:dev1`), '2026-11');

  const habitsChanged = await syncHabitsSnapshot(rt, {
    simpleCounters: {
      h1: { id: 'h1', title: 'Water', type: 'ClickCounter', isEnabled: true, countOnDay: { '2026-12-24': 3 } },
    },
  } as never);
  assert.equal(habitsChanged, true);
  assert.equal(rt.ownBlob.habits?.h1.title, 'Water');

  const teleChanged = await syncTelemetrySnapshot(
    rt,
    [{ id: 't1', tagIds: ['tag1'], dueDay: '2026-12-24', isDone: false }] as never,
    [] as never,
    [{ id: 'tag1', title: 'Deep' }] as never,
    { taskRepeatCfgs: {} } as never,
  );
  assert.equal(teleChanged, true);

  await refreshDayContext(rt);
  await refreshConfig(rt);
  await refreshProjectTitles(rt);
  mock.synced.set(STORAGE_KEYS.PREFS_KEY, '{invalid-json');
  await refreshPrefs(rt);
  assert.equal(rt.projectTitles.p1, 'Core');
  assert.equal(rt.prefs.activeTab, 'today');
});
