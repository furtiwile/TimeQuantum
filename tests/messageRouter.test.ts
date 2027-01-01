import assert from 'node:assert/strict';
import test from 'node:test';
import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import { SESSION_KIND, STORAGE_KEYS } from '../src/domain/types';
import { createPowerPreset } from '../src/domain/config';
import { createHostRuntime } from '../src/entrypoints/host/hostState';
import { registerMessageRouter } from '../src/entrypoints/host/messageRouter';

interface RouterHarness {
  send: (msg: unknown) => Promise<Record<string, unknown>>;
  synced: Map<string, string>;
  secrets: Map<string, string>;
  registered: string[];
  counterCalls: Array<{ fn: string; args: unknown[] }>;
  updateTaskCalls: Array<{ taskId: string; updates: Record<string, unknown> }>;
  rt: ReturnType<typeof createHostRuntime>;
}

function createRouterHarness(options?: { withSetSimpleCounterDate?: boolean }): RouterHarness {
  const synced = new Map<string, string>();
  const secrets = new Map<string, string>();
  const registered: string[] = [];
  const counterCalls: Array<{ fn: string; args: unknown[] }> = [];
  const updateTaskCalls: Array<{ taskId: string; updates: Record<string, unknown> }> = [];
  let handler: ((msg: unknown) => Promise<unknown>) | null = null;

  const api: Record<string, unknown> = {
    Hooks: {
      ACTION: 'ACTION',
      TASK_COMPLETE: 'TASK_COMPLETE',
      TASK_DELETE: 'TASK_DELETE',
      CURRENT_TASK_CHANGE: 'CURRENT_TASK_CHANGE',
      DAY_CHANGE: 'DAY_CHANGE',
      PERSISTED_DATA_CHANGED: 'PERSISTED_DATA_CHANGED',
    },
    onMessage: (cb: (msg: unknown) => Promise<unknown>) => {
      handler = cb;
    },
    persistDataSynced: async (dataStr: string, key?: string) => {
      synced.set(key || '__default__', dataStr);
    },
    loadSyncedData: async (key?: string) => synced.get(key || '__default__') ?? null,
    listSyncedDataKeys: async (prefix?: string) =>
      Array.from(synced.keys()).filter((k) => !prefix || k.startsWith(prefix)),
    getSecret: async (key: string) => secrets.get(key) ?? null,
    setSecret: async (key: string, value: string) => {
      secrets.set(key, value);
    },
    registerHook: (hook: string) => {
      registered.push(hook);
    },
    getTasks: async () => [],
    getArchivedTasks: async () => [],
    getAllTags: async () => [],
    getAllProjects: async () => [],
    getConfig: async () => ({}),
    getAppState: async () => ({ simpleCounters: {}, taskRepeatCfgs: {} }),
    setCounter: async (id: string, value: number) => {
      counterCalls.push({ fn: 'setCounter', args: [id, value] });
    },
    updateTask: async (taskId: string, updates: Record<string, unknown>) => {
      updateTaskCalls.push({ taskId, updates });
    },
    updateSimpleCounter: async (id: string, updates: { title?: string }) => {
      counterCalls.push({ fn: 'updateSimpleCounter', args: [id, updates] });
    },
    showSnack: () => {},
  };

  if (options?.withSetSimpleCounterDate) {
    api.setSimpleCounterDate = async (id: string, date: string, value: number) => {
      counterCalls.push({ fn: 'setSimpleCounterDate', args: [id, date, value] });
    };
  }

  const rt = createHostRuntime(api as unknown as PluginAPIType, { warn: () => {} });
  rt.deviceId = 'dev-router';
  rt.initialized = true;
  rt.dayContext = { todayStr: '2026-12-24', startOfNextDayDiffMs: 0 };
  registerMessageRouter(rt);

  return {
    send: async (msg: unknown) => {
      assert.ok(handler, 'onMessage handler should be registered');
      return (await handler(msg)) as Record<string, unknown>;
    },
    synced,
    secrets,
    registered,
    counterCalls,
    updateTaskCalls,
    rt,
  };
}

test('messageRouter rejects invalid and unknown messages cleanly', async () => {
  const h = createRouterHarness();
  assert.deepEqual(await h.send(null), { ok: false, error: 'Invalid message' });
  assert.deepEqual(await h.send({ nope: 123 }), { ok: false, error: 'Invalid message' });
  assert.deepEqual(await h.send({ type: 'nonexistentCommand' }), { ok: false, error: 'Unknown message type' });
});

test('messageRouter handles savePrefs, saveDevicePowerPrefs, and setDeviceLabel', async () => {
  const h = createRouterHarness();
  h.rt.powerPrefs = createPowerPreset('ultra', true);

  const prefsRes = await h.send({ type: 'savePrefs', prefs: { activeTab: 'year', groupBy: 'tag' } });
  assert.equal(prefsRes.ok, true);
  assert.equal((prefsRes.prefs as { activeTab: string }).activeTab, 'year');
  assert.ok(h.synced.has(STORAGE_KEYS.PREFS_KEY));

  // Enabling hooks through saveDevicePowerPrefs registers them dynamically
  const powerRes = await h.send({
    type: 'saveDevicePowerPrefs',
    powerPrefs: { ...createPowerPreset('full', false), enableActionHook: true, enableTaskEventHooks: true },
  });
  assert.equal(powerRes.ok, true);
  assert.deepEqual(h.registered, ['ACTION', 'TASK_COMPLETE', 'TASK_DELETE']);
  assert.ok(h.secrets.has(STORAGE_KEYS.DEVICE_POWER_PREFS_KEY));

  // Device label is trimmed and clamped to 32 chars
  const labelRes = await h.send({ type: 'setDeviceLabel', label: '   ' + 'A'.repeat(45) });
  assert.equal(labelRes.ok, true);
  assert.equal(h.rt.ownBlob.deviceLabel?.length, 32);
});

test('messageRouter handles session CRUD, split, merge, and note updates', async () => {
  const h = createRouterHarness();
  const baseSec = Math.floor(new Date(2026, 11, 24, 9, 0).getTime() / 1000);

  // Upsert session with note
  const up1 = await h.send({
    type: 'upsertSession',
    startSec: baseSec,
    durationSec: 3600,
    taskId: 't1',
    title: 'Design API',
    projectId: 'p1',
    projectTitle: 'Backend',
    kind: SESSION_KIND.WORK,
    note: 'Initial note text',
  });
  assert.equal(up1.ok, true);
  assert.equal(h.rt.ownBlob.sessions.length, 1);
  assert.equal(h.rt.ownRecentNotes.t1, 'Initial note text');
  assert.deepEqual(h.updateTaskCalls, [{ taskId: 't1', updates: { notes: 'Initial note text' } }]);

  // Manual task IDs do not call SP updateTask
  await h.send({
    type: 'upsertSession',
    startSec: baseSec + 7200,
    durationSec: 600,
    taskId: 'manual_abc',
    title: 'Manual',
    projectId: '',
    projectTitle: '',
    kind: SESSION_KIND.WORK,
    note: 'Local note',
  });
  assert.equal(h.updateTaskCalls.length, 1);

  // Split session into two halves with a 5-min gap
  const origKey = `${baseSec}:3600:t1:${SESSION_KIND.WORK}`;
  const splitRes = await h.send({ type: 'splitSession', key: origKey, splitAtSec: baseSec + 1800, gapSec: 300 });
  assert.equal(splitRes.ok, true);
  assert.equal(h.rt.ownBlob.sessions.length, 3);

  // Merge them back together
  const keyA = `${baseSec}:1800:t1:${SESSION_KIND.WORK}`;
  const keyB = `${baseSec + 2100}:1500:t1:${SESSION_KIND.WORK}`;
  const mergeRes = await h.send({ type: 'mergeSessions', keyA, keyB });
  assert.equal(mergeRes.ok, true);
  assert.equal(h.rt.ownBlob.sessions.length, 2);

  // Clearing note deletes from both recent and archive notes
  h.rt.ownArchiveNotes.t1 = 'Old archived note';
  await h.send({
    type: 'upsertSession',
    originalKey: `${baseSec}:3600:t1:${SESSION_KIND.WORK}`,
    startSec: baseSec,
    durationSec: 3600,
    taskId: 't1',
    title: 'Design API',
    projectId: 'p1',
    projectTitle: 'Backend',
    kind: SESSION_KIND.WORK,
    note: '',
  });
  assert.equal(h.rt.ownRecentNotes.t1, undefined);
  assert.equal(h.rt.ownArchiveNotes.t1, undefined);

  // Delete session records tombstone
  const delKey = `${baseSec}:3600:t1:${SESSION_KIND.WORK}`;
  const delRes = await h.send({ type: 'deleteSession', key: delKey });
  assert.equal(delRes.ok, true);
  assert.equal(h.rt.ownBlob.sessions.length, 1);
  assert.ok(h.rt.ownBlob.deletedSessionKeys?.includes(delKey));
});

test('messageRouter handles habit edit/delete/restore/cleanup and API fallbacks', async () => {
  const hFallback = createRouterHarness({ withSetSimpleCounterDate: false });
  await hFallback.send({ type: 'editHabit', habitId: 'h1', title: 'Water', dayKey: '2026-12-24', value: 5 });
  assert.equal(hFallback.rt.ownBlob.habits?.h1.countOnDay['2026-12-24'], 5);
  assert.deepEqual(hFallback.counterCalls.map((c) => c.fn), ['setCounter', 'updateSimpleCounter']);

  const hDate = createRouterHarness({ withSetSimpleCounterDate: true });
  await hDate.send({ type: 'editHabit', habitId: 'h2', title: 'Read', dayKey: '2026-12-20', value: 30 });
  assert.deepEqual(hDate.counterCalls.map((c) => c.fn), ['setSimpleCounterDate', 'updateSimpleCounter']);

  // Delete & restore habit
  await hDate.send({ type: 'deleteHabit', habitId: 'h2' });
  assert.ok(hDate.rt.ownBlob.deletedHabitIds?.includes('h2'));
  await hDate.send({ type: 'restoreHabit', habitId: 'h2' });
  assert.ok(!hDate.rt.ownBlob.deletedHabitIds?.includes('h2'));

  // Delete disabled habits
  hDate.rt.ownBlob.habits!.h_off = { id: 'h_off', title: 'Old', type: 'ClickCounter', isEnabled: false, countOnDay: {} };
  const cleanRes = await hDate.send({ type: 'deleteDisabledHabits' });
  assert.equal(cleanRes.ok, true);
  assert.equal(cleanRes.removed, 1);
  assert.equal(hDate.rt.ownBlob.habits?.h_off, undefined);
});

test('messageRouter handles exportBackup, importBackup, pruneNow, notes storage, and compression', async () => {
  const h = createRouterHarness();
  const ts = Math.floor(Date.now() / 1000) - 3600;
  const importRes = await h.send({
    type: 'importBackup',
    payload: {
      schema: 1,
      exportedAt: '2026-12-24T10:00:00.000Z',
      pluginVersion: '0.2.0',
      sessions: [[ts, 1800, 't_imp', 'p_imp', SESSION_KIND.WORK]],
      summaries: {},
      taskTitles: { t_imp: 'Imported Task' },
      projectTitles: { p_imp: 'Imported Proj' },
      taskNotes: { t_imp: 'Imported note body' },
    },
  });
  assert.equal(importRes.ok, true);
  assert.equal(importRes.addedSessions, 1);
  assert.equal(h.rt.ownRecentNotes.t_imp, 'Imported note body');

  const exported = await h.send({ type: 'exportBackup' });
  assert.equal(exported.schema, 1);
  assert.equal((exported.sessions as unknown[]).length, 1);

  const storageRes = await h.send({ type: 'estimateNotesStorage' });
  assert.equal(storageRes.ok, true);
  assert.ok((storageRes.report as { totalNotesCount: number }).totalNotesCount >= 1);

  const compRes = await h.send({ type: 'applyNotesCompression', mode: 'always', days: 7 });
  assert.equal(compRes.ok, true);
  assert.equal(h.rt.prefs.notesCompressionMode, 'always');

  const pruneRes = await h.send({ type: 'pruneNow' });
  assert.equal(pruneRes.ok, true);
  assert.equal(pruneRes.rolledUp, 0);

  const bgSnap = await h.send({ type: 'getSnapshot', isBackground: true });
  assert.ok(bgSnap.store && bgSnap.config && bgSnap.powerPrefs);
});

test('messageRouter splits and merges sessions originating from a remote device blob', async () => {
  const h = createRouterHarness();
  const baseSec = Math.floor(new Date(2026, 11, 24, 14, 0).getTime() / 1000);
  h.synced.set(
    `${STORAGE_KEYS.DEVICE_KEY_PREFIX}remote1`,
    JSON.stringify({
      schema: 1,
      deviceId: 'remote1',
      deviceLabel: 'Phone',
      updatedAt: 1000,
      sessions: [[baseSec, 3600, 'tRemote', 'p1', SESSION_KIND.WORK]],
      summaries: {},
      taskTitles: { tRemote: 'Remote Task' },
      projectTitles: { p1: 'Proj' },
    }),
  );

  // Split remote session
  const remoteKey = `${baseSec}:3600:tRemote:${SESSION_KIND.WORK}`;
  const splitRes = await h.send({ type: 'splitSession', key: remoteKey, splitAtSec: baseSec + 1800 });
  assert.equal(splitRes.ok, true);
  assert.ok(h.rt.ownBlob.deletedSessionKeys?.includes(remoteKey));
  assert.equal(h.rt.ownBlob.sessions.length, 2);

  // Merge the two split halves back
  const keyA = `${baseSec}:1800:tRemote:${SESSION_KIND.WORK}`;
  const keyB = `${baseSec + 1800}:1800:tRemote:${SESSION_KIND.WORK}`;
  const mergeRes = await h.send({ type: 'mergeSessions', keyA, keyB });
  assert.equal(mergeRes.ok, true);
  assert.equal(h.rt.ownBlob.sessions.length, 1);
  assert.equal(h.rt.ownBlob.sessions[0][1], 3600);
});

test('messageRouter archives expired sessions into yearly cold keys, exports full history, and respects restorePrefs', async () => {
  const h = createRouterHarness();
  const oldSec = Math.floor(new Date(2024, 2, 10, 10, 0).getTime() / 1000);
  h.rt.ownBlob.sessions = [[oldSec, 2400, 'tOld', 'p1', SESSION_KIND.WORK]];
  h.rt.ownBlob.taskTitles = { tOld: 'Archived Task' };

  const pruneRes = await h.send({ type: 'pruneNow' });
  assert.equal(pruneRes.ok, true);
  assert.equal(h.rt.ownBlob.sessions.length, 0);
  assert.ok(h.synced.has(`${STORAGE_KEYS.ARCHIVE_KEY_PREFIX}dev-router:2024`));

  const exported = await h.send({ type: 'exportBackup' });
  assert.equal((exported.sessions as unknown[]).length, 1);
  assert.ok(exported.prefs);

  // importBackup ignores prefs unless restorePrefs is true
  const prevWorkMode = h.rt.prefs.defaultWorkMode;
  await h.send({
    type: 'importBackup',
    payload: { ...(exported as Record<string, unknown>), prefs: { ...(exported.prefs as Record<string, unknown>), defaultWorkMode: 'non_working' } },
    restorePrefs: false,
  });
  assert.equal(h.rt.prefs.defaultWorkMode, prevWorkMode);

  await h.send({
    type: 'importBackup',
    payload: { ...(exported as Record<string, unknown>), prefs: { ...(exported.prefs as Record<string, unknown>), defaultWorkMode: 'non_working' } },
    restorePrefs: true,
  });
  assert.equal(h.rt.prefs.defaultWorkMode, 'non_working');
});

test('messageRouter handles recordLocalBackup and verifyBackup without mutating store', async () => {
  const h = createRouterHarness();
  const baseSec = Math.floor(new Date(2026, 11, 24, 9, 0).getTime() / 1000);
  h.rt.ownBlob.sessions = [[baseSec, 1800, 't1', 'p1', SESSION_KIND.WORK]];
  const exported = await h.send({ type: 'exportBackup' });

  const verifyRes = await h.send({ type: 'verifyBackup', payload: exported });
  assert.equal(verifyRes.ok, true);
  assert.equal(verifyRes.integrity, 'verified');
  assert.equal((verifyRes.preview as { totalSessions: number }).totalSessions, 1);
  assert.equal((verifyRes.preview as { newSessions: number }).newSessions, 0);

  const recRes = await h.send({
    type: 'recordLocalBackup',
    receipt: {
      exportedAtMs: Date.now(),
      exportedDay: '2026-12-24',
      filename: 'time-quantum-backup-2026-12-24.json.gz',
      scope: 'full',
      format: 'json.gz',
      byteSize: 400,
      sessionCount: 1,
      noteCount: 0,
      habitCount: 0,
      dataHash: 'h1',
      integrityHash: String(exported.integrityHash || ''),
    },
  });
  assert.equal(recRes.ok, true);
  const snap = recRes.snapshot as { backupStatus?: { lastReceipt?: { filename: string }; history: unknown[] } };
  assert.equal(snap.backupStatus?.lastReceipt?.filename, 'time-quantum-backup-2026-12-24.json.gz');
  assert.equal(snap.backupStatus?.history.length, 1);
});
