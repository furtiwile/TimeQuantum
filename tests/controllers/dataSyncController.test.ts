import assert from 'node:assert/strict';
import test from 'node:test';
import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import { DEFAULT_CONFIG, DEFAULT_PREFS, DEFAULT_TOGGLES, HostMessage, HostSnapshot } from '../../src/domain/types';
import { createPowerPreset } from '../../src/domain/config';
import { createDataSyncController } from '../../src/entrypoints/ui/controllers/dataSyncController';
import { createUiStore } from '../../src/entrypoints/ui/state/uiStore';
import { makeStore } from '../analytics/fixtures';

function makeSnap(overrides: Partial<HostSnapshot> = {}): HostSnapshot {
  return {
    store: makeStore([]),
    config: DEFAULT_CONFIG,
    prefs: {
      ...DEFAULT_PREFS,
      defaultPeriod: 'week',
      defaultView: 'overview',
      defaultGroupBy: 'tag',
      defaultProjectId: 'pDef',
      defaultTagId: 'tDef',
      defaultWorkMode: 'working',
      toggles: { ...DEFAULT_TOGGLES },
    },
    powerPrefs: createPowerPreset('full', false),
    registeredHooks: { actionHook: true, taskEventHooks: true },
    dayContext: { todayStr: '2026-12-21', startOfNextDayDiffMs: 0 },
    ...overrides,
  };
}

function makeFakePluginApi() {
  let archivedCalls = 0;
  let dataChangedCb: (() => void) | null = null;
  const api = {
    Hooks: { DATA_CHANGED: 'DATA_CHANGED' },
    registerHook: (hook: string, cb: () => void) => {
      if (hook === 'DATA_CHANGED') dataChangedCb = cb;
    },
    getTasks: async () => [{ id: 't1', title: 'Live' }],
    getArchivedTasks: async () => {
      archivedCalls += 1;
      return [{ id: 'tArch', title: 'Archived' }];
    },
    getAllProjects: async () => [{ id: 'p1', title: 'Alpha' }],
    getAllTags: async () => [{ id: 'tag1', title: 'Deep' }],
    getAppState: async () => ({ simpleCounters: {}, workContext: { workStart: { '2026-12-21': 100 } } }),
  } as unknown as PluginAPIType;

  return {
    api,
    archivedCalls: () => archivedCalls,
    triggerDataChanged: () => dataChangedCb?.(),
  };
}

test('dataSyncController fetches demo mode via getDemoSpData and applies boot defaults once', async () => {
  const ui = createUiStore();
  const fake = makeFakePluginApi();
  const sentTypes: string[] = [];
  let applied = 0;

  const ctrl = createDataSyncController({
    pluginApi: fake.api,
    store: ui,
    isDemoMode: true,
    onDataApplied: () => {
      applied += 1;
    },
    onLiveTick: () => {},
    sendMessage: async <T>(msg: HostMessage) => {
      sentTypes.push(msg.type);
      if (msg.type === 'getDemoSpData') {
        return { tasks: [{ id: 'd1', title: 'Demo' }], archivedTasks: [], projects: [], tags: [], simpleCounters: {} } as T;
      }
      return makeSnap() as T;
    },
  });

  await ctrl.fetchAllData(false);
  assert.deepEqual(sentTypes, ['getSnapshot', 'getDemoSpData']);
  assert.equal(applied, 1);
  assert.equal(ui.getSnapshot()?.prefs.selectedPeriod, 'week');
  assert.equal(ui.getSnapshot()?.prefs.activeTab, 'week');
  assert.equal(ui.getSnapshot()?.prefs.groupBy, 'tag');
  assert.equal(ui.getSnapshot()?.prefs.selectedProjectId, 'pDef');
  assert.equal(ui.getSnapshot()?.prefs.selectedTagId, 'tDef');
  assert.equal(ui.getSnapshot()?.prefs.selectedWorkMode, 'working');
  assert.equal(ui.getAnchorDay(), '2026-12-21');
  assert.equal(ui.getSpData()?.tasks[0].id, 'd1');

  // Second fetch does NOT re-apply boot defaults
  await ctrl.fetchAllData(true);
  assert.equal(applied, 2);
});

test('dataSyncController caches archived tasks within TTL and cancels stale fetchSeq races', async () => {
  const ui = createUiStore();
  const fake = makeFakePluginApi();
  let call = 0;
  let resolveFirst!: (val: HostSnapshot) => void;

  const ctrl = createDataSyncController({
    pluginApi: fake.api,
    store: ui,
    isDemoMode: false,
    onDataApplied: () => {},
    onLiveTick: () => {},
    sendMessage: async <T>(msg: HostMessage) => {
      if (msg.type === 'getSnapshot') {
        call += 1;
        if (call === 1) {
          return new Promise<T>((res) => {
            resolveFirst = res as (val: HostSnapshot) => void;
          });
        }
        return makeSnap({ dayContext: { todayStr: '2026-12-22', startOfNextDayDiffMs: 0 } }) as T;
      }
      throw new Error('unexpected');
    },
  });

  const p1 = ctrl.fetchAllData(false);
  const p2 = ctrl.fetchAllData(true);
  await p2;
  assert.equal(ui.getAnchorDay(), '2026-12-22');

  // Stale first fetch resolves later and must NOT overwrite newer anchorDay
  resolveFirst(makeSnap({ dayContext: { todayStr: '2026-12-01', startOfNextDayDiffMs: 0 } }));
  await p1;
  assert.equal(ui.getAnchorDay(), '2026-12-22');

  // Archived tasks fetched only once inside TTL (first call ran; second hit or ran concurrently before cache populated)
  const before = fake.archivedCalls();
  await ctrl.fetchAllData(true);
  assert.equal(fake.archivedCalls(), before);
});

test('dataSyncController rolls back requested archive years on failure and retries later', async () => {
  const ui = createUiStore();
  ui.setSnapshot(
    makeSnap({
      store: makeStore([], {
        archiveInfo: { years: ['2024'], loadedYears: [], archiveKeyCount: 1, totalCompressedBytes: 10 },
      }),
    }),
  );
  ui.setAnchorDay('2024-06-15');
  const fake = makeFakePluginApi();
  let fail = true;
  let attempts = 0;

  const ctrl = createDataSyncController({
    pluginApi: fake.api,
    store: ui,
    isDemoMode: false,
    onDataApplied: () => {},
    onLiveTick: () => {},
    sendMessage: async <T>() => {
      attempts += 1;
      if (fail) throw new Error('offline');
      return makeSnap({
        store: makeStore([], {
          archiveInfo: { years: ['2024'], loadedYears: ['2024'], archiveKeyCount: 1, totalCompressedBytes: 10 },
        }),
      }) as T;
    },
  });

  await ctrl.ensureArchivesForCurrentView();
  assert.equal(attempts, 1);
  assert.deepEqual(ui.getRequestedArchiveYears(), []);
  assert.equal(ui.isArchiveFetchInFlight(), false);

  fail = false;
  await ctrl.ensureArchivesForCurrentView();
  assert.equal(attempts, 2);
  assert.deepEqual(ui.getRequestedArchiveYears(), ['2024']);
  assert.equal(ui.isArchiveFetchInFlight(), false);
});

test('dataSyncController subscribeDataChanged honors liveUiRefresh, open dialog dirty flag, and flushIfDirty', async () => {
  const ui = createUiStore();
  const fake = makeFakePluginApi();
  let fetches = 0;
  const origDoc = (globalThis as { document?: unknown }).document;
  let dialogOpen = true;
  (globalThis as { document?: unknown }).document = {
    hidden: false,
    querySelector: (sel: string) => (sel === 'dialog[open]' && dialogOpen ? { open: true } : null),
  };

  try {
    const ctrl = createDataSyncController({
      pluginApi: fake.api,
      store: ui,
      isDemoMode: false,
      onDataApplied: () => {},
      onLiveTick: () => {},
      sendMessage: async <T>(msg: HostMessage) => {
        if (msg.type === 'getSnapshot') fetches += 1;
        if (msg.type === 'getDemoSpData') return { tasks: [], archivedTasks: [], projects: [], tags: [] } as T;
        return makeSnap() as T;
      },
    });
    ctrl.subscribeDataChanged();

    // Respects liveUiRefresh === false
    ui.setSnapshot(makeSnap({ powerPrefs: { ...createPowerPreset('full', false), liveUiRefresh: false } }));
    fake.triggerDataChanged();
    assert.equal(fetches, 0);

    // When dialog is open, sets dirty without fetching
    ui.setSnapshot(makeSnap({ powerPrefs: { ...createPowerPreset('full', false), liveUiRefresh: true } }));
    fake.triggerDataChanged();
    assert.equal(fetches, 0);

    // Closing dialog & calling flushIfDirty triggers fetch
    dialogOpen = false;
    ctrl.flushIfDirty();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fetches, 1);

    // Second flush is a no-op because dirty flag cleared
    ctrl.flushIfDirty();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fetches, 1);

    ctrl.clearTimers();
  } finally {
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDoc;
  }
});

test('dataSyncController uses 60s throttle when window is unfocused even on live today', async () => {
  const ui = createUiStore();
  let dataChangedCb: (() => void) | null = null;
  let scheduledDelay = -1;
  const origSetTimeout = globalThis.setTimeout;
  const origDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = { hidden: false, hasFocus: () => true, querySelector: () => null };
  (globalThis as { setTimeout: unknown }).setTimeout = (fn: () => void, ms?: number) => {
    scheduledDelay = ms ?? 0;
    return origSetTimeout(fn, 100_000);
  };

  try {
    const api = {
      Hooks: { DATA_CHANGED: 'DATA_CHANGED' },
      registerHook: (hook: string, cb: () => void) => {
        if (hook === 'DATA_CHANGED') dataChangedCb = cb;
      },
      isWindowFocused: () => false,
      getTasks: async () => [],
      getArchivedTasks: async () => [],
      getAllProjects: async () => [],
      getAllTags: async () => [],
      getAppState: async () => ({}),
    } as unknown as PluginAPIType;

    const ctrl = createDataSyncController({
      pluginApi: api,
      store: ui,
      isDemoMode: false,
      onDataApplied: () => {},
      onLiveTick: () => {},
      sendMessage: async <T>(msg: HostMessage) => {
        if (msg.type === 'getDemoSpData') return { tasks: [], archivedTasks: [], projects: [], tags: [] } as T;
        return makeSnap() as T;
      },
    });
    ui.setSnapshot(
      makeSnap({
        store: makeStore([], {
          activeSession: {
            taskId: 't1',
            taskTitle: 'Live',
            projectId: 'p1',
            projectTitle: 'Alpha',
            startMs: Date.now() - 60_000,
            startTimeSpentMs: 0,
            lastHeartbeatMs: Date.now(),
            dayKey: '2026-12-21',
          },
        }),
        prefs: { ...DEFAULT_PREFS, activeTab: 'today', toggles: { ...DEFAULT_TOGGLES } },
        powerPrefs: { ...createPowerPreset('full', false), liveUiRefresh: true },
      }),
    );
    ui.setAnchorDay('2026-12-21');
    ctrl.subscribeDataChanged();

    // First event runs immediately (elapsed >= throttle), second schedules at 60s (unfocused)
    dataChangedCb!();
    await new Promise((r) => origSetTimeout(r, 0));
    dataChangedCb!();
    assert.ok(scheduledDelay > 50_000 && scheduledDelay <= 60_000, `Expected ~60s delay, got ${scheduledDelay}`);
    ctrl.clearTimers();
  } finally {
    (globalThis as { setTimeout: unknown }).setTimeout = origSetTimeout;
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDoc;
  }
});

test('dataSyncController handleVisibilityChange and flushIfDirty cancel pending refreshTimer', async () => {
  const ui = createUiStore();
  let dataChangedCb: (() => void) | null = null;
  let clearedCount = 0;
  let fetches = 0;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origDoc = (globalThis as { document?: unknown }).document;
  const fakeDoc = { hidden: false, hasFocus: () => true, querySelector: () => null };
  (globalThis as { document?: unknown }).document = fakeDoc;
  (globalThis as { setTimeout: unknown }).setTimeout = (fn: () => void) => origSetTimeout(fn, 100_000);
  (globalThis as { clearTimeout: unknown }).clearTimeout = (id: ReturnType<typeof setTimeout>) => {
    clearedCount += 1;
    origClearTimeout(id);
  };

  try {
    const api = {
      Hooks: { DATA_CHANGED: 'DATA_CHANGED' },
      registerHook: (hook: string, cb: () => void) => {
        if (hook === 'DATA_CHANGED') dataChangedCb = cb;
      },
      getTasks: async () => [],
      getArchivedTasks: async () => [],
      getAllProjects: async () => [],
      getAllTags: async () => [],
      getAppState: async () => ({}),
    } as unknown as PluginAPIType;

    const ctrl = createDataSyncController({
      pluginApi: api,
      store: ui,
      isDemoMode: false,
      onDataApplied: () => {},
      onLiveTick: () => {},
      sendMessage: async <T>(msg: HostMessage) => {
        if (msg.type === 'getSnapshot') fetches += 1;
        if (msg.type === 'getDemoSpData') return { tasks: [], archivedTasks: [], projects: [], tags: [] } as T;
        return makeSnap() as T;
      },
    });
    ui.setSnapshot(makeSnap({ powerPrefs: { ...createPowerPreset('full', false), liveUiRefresh: true } }));
    ctrl.subscribeDataChanged();

    // 1. First event runs immediately and sets lastRefreshAt
    dataChangedCb!();
    await new Promise((r) => origSetTimeout(r, 0));
    assert.equal(fetches, 1);

    // 2. Hidden event sets dirtyWhileHidden; visible event inside throttle schedules refreshTimer
    fakeDoc.hidden = true;
    dataChangedCb!();
    fakeDoc.hidden = false;
    dataChangedCb!();
    const clearedBeforeFlush = clearedCount;
    ctrl.flushIfDirty();
    await new Promise((r) => origSetTimeout(r, 0));
    assert.ok(clearedCount > clearedBeforeFlush, 'flushIfDirty must clear pending refreshTimer');
    assert.equal(fetches, 2);

    // 3. Repeat with handleVisibilityChange (dirtyWhileHidden + pending refreshTimer)
    fakeDoc.hidden = true;
    dataChangedCb!();
    fakeDoc.hidden = false;
    dataChangedCb!();
    const clearedBeforeVis = clearedCount;
    ctrl.handleVisibilityChange();
    await new Promise((r) => origSetTimeout(r, 0));
    assert.ok(clearedCount > clearedBeforeVis, 'handleVisibilityChange must clear pending refreshTimer');
    assert.equal(fetches, 3);

    ctrl.clearTimers();
  } finally {
    (globalThis as { setTimeout: unknown }).setTimeout = origSetTimeout;
    (globalThis as { clearTimeout: unknown }).clearTimeout = origClearTimeout;
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDoc;
  }
});

test('dataSyncController skips DATA_CHANGED hook in demo mode and defers updates while unfocused', async () => {
  const ui = createUiStore();
  let demoHookCalls = 0;
  const demoApi = {
    Hooks: { DATA_CHANGED: 'DATA_CHANGED' },
    registerHook: () => {
      demoHookCalls += 1;
    },
    getTasks: async () => [],
    getArchivedTasks: async () => [],
    getAllProjects: async () => [],
    getAllTags: async () => [],
    getAppState: async () => ({}),
  } as unknown as PluginAPIType;

  const demoCtrl = createDataSyncController({
    pluginApi: demoApi,
    store: ui,
    isDemoMode: true,
    onDataApplied: () => {},
    onLiveTick: () => {},
    sendMessage: async <T>() => makeSnap() as T,
  });
  demoCtrl.subscribeDataChanged();
  assert.equal(demoHookCalls, 0);

  // Live mode defers DATA_CHANGED while window is unfocused and flushes on focus
  let dataChangedCb: (() => void) | null = null;
  let fetches = 0;
  const origDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    hidden: false,
    hasFocus: () => true,
    querySelector: () => null,
  };
  try {
    const liveApi = {
      Hooks: { DATA_CHANGED: 'DATA_CHANGED' },
      registerHook: (_h: string, cb: () => void) => {
        dataChangedCb = cb;
      },
      getTasks: async () => [],
      getArchivedTasks: async () => [],
      getAllProjects: async () => [],
      getAllTags: async () => [],
      getAppState: async () => ({}),
    } as unknown as PluginAPIType;

    const liveCtrl = createDataSyncController({
      pluginApi: liveApi,
      store: ui,
      isDemoMode: false,
      onDataApplied: () => {},
      onLiveTick: () => {},
      sendMessage: async <T>(msg: HostMessage) => {
        if (msg.type === 'getSnapshot') fetches += 1;
        return makeSnap() as T;
      },
    });
    ui.setSnapshot(makeSnap({ powerPrefs: { ...createPowerPreset('full', false), liveUiRefresh: true } }));
    liveCtrl.subscribeDataChanged();
    assert.ok(dataChangedCb);
    const triggerDataChanged = dataChangedCb as () => void;

    liveCtrl.handleWindowFocusChange(false);
    triggerDataChanged();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fetches, 0);

    liveCtrl.handleWindowFocusChange(true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fetches, 1);
    liveCtrl.clearTimers();
  } finally {
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDoc;
  }
});
