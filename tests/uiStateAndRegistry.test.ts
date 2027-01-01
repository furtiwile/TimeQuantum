import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, DEFAULT_PREFS, DEFAULT_TOGGLES, HostSnapshot, SESSION_KIND } from '../src/domain/types';
import { createPowerPreset } from '../src/domain/config';
import { createUiStore } from '../src/entrypoints/ui/state/uiStore';
import {
  BACKGROUND_POWER_DEFS,
  CALLOUT_TOGGLE_DEFS,
  CHART_GROUPS,
  CHART_TOGGLE_DEFS,
  DISPLAY_POWER_DEFS,
  INSIGHT_TOGGLE_DEFS,
  KPI_FEATURE_DEFS,
} from '../src/entrypoints/ui/dialogs/settings/toggleRegistry';
import { createSectionDiffer } from '../src/entrypoints/ui/core/dom';
import { sendHostMessage } from '../src/entrypoints/ui/core/hostClient';
import { makeStore } from './analytics/fixtures';

function makeSnapshot(overrides: Partial<HostSnapshot> = {}): HostSnapshot {
  return {
    store: makeStore([
      [Math.floor(new Date(2026, 11, 21, 9, 0).getTime() / 1000), 1800, 't1', 'p1', SESSION_KIND.WORK],
      [Math.floor(new Date(2026, 11, 21, 10, 0).getTime() / 1000), 1200, 't2', 'p1', SESSION_KIND.WORK],
    ]),
    config: DEFAULT_CONFIG,
    prefs: { ...DEFAULT_PREFS, toggles: { ...DEFAULT_TOGGLES } },
    powerPrefs: createPowerPreset('full', false),
    registeredHooks: { actionHook: true, taskEventHooks: true },
    dayContext: { todayStr: '2026-12-21', startOfNextDayDiffMs: 0 },
    ...overrides,
  };
}

test('uiStore manages pending deletes, effectiveToggles, note fallback, and archive year tracking', () => {
  const ui = createUiStore();
  assert.equal(ui.computeCurrentAnalytics(), null);
  assert.deepEqual(ui.effectiveToggles(), DEFAULT_PREFS.toggles);
  assert.deepEqual(ui.collectNeededArchiveYears(), []);

  const snap = makeSnapshot({
    store: makeStore(
      [
        [1766300000, 1800, 't1', 'p1', 0],
        [1766303600, 1200, 't2', 'p1', 0],
      ],
      {
        taskNotes: { t1: 'store note 1', t2: 'store note 2', t3: 'store note 3' },
        archiveInfo: { years: ['2024', '2025'], loadedYears: [], archiveKeyCount: 2, totalCompressedBytes: 100 },
      },
    ),
  });

  ui.addPendingDelete('1766300000:1800:t1:0');
  ui.setSnapshot(snap);
  assert.equal(ui.getSnapshot()?.store.sessions.length, 1);
  assert.equal(ui.getSnapshot()?.store.sessions[0][2], 't2');

  ui.removePendingDelete('1766300000:1800:t1:0');
  ui.setSnapshot(snap);
  assert.equal(ui.getSnapshot()?.store.sessions.length, 2);

  ui.setSpData({
    tasks: [{ id: 't1', title: 'T1', notes: 'active note' }],
    archivedTasks: [{ id: 't2', title: 'T2', notes: 'archived note' }],
    projects: [],
    tags: [],
  });
  assert.equal(ui.resolveTaskNote('t1'), 'active note');
  assert.equal(ui.resolveTaskNote('t2'), 'archived note');
  assert.equal(ui.resolveTaskNote('t3'), 'store note 3');
  assert.equal(ui.resolveTaskNote('missing'), '');

  // Archive year tracking crosses year boundary (2025-01-02 - 7d -> 2024)
  ui.setAnchorDay('2025-01-02');
  assert.deepEqual(ui.collectNeededArchiveYears(), ['2025', '2024']);
  // While still unloaded in snapshot, collectNeededArchiveYears keeps returning needed years
  assert.deepEqual(ui.collectNeededArchiveYears(), ['2025', '2024']);
  assert.deepEqual(ui.getRequestedArchiveYears(), ['2025', '2024']);

  // Once snapshot reports those years loaded, returns empty
  ui.setSnapshot(
    makeSnapshot({
      store: makeStore([], {
        taskNotes: { t1: 'store note 1', t2: 'store note 2', t3: 'store note 3' },
        archiveInfo: { years: ['2024', '2025'], loadedYears: ['2024', '2025'], archiveKeyCount: 2, totalCompressedBytes: 100 },
      }),
    }),
  );
  assert.deepEqual(ui.collectNeededArchiveYears(), []);

  // Restore unloaded snapshot; unmarkArchiveYears rolls back failed year so later navigation retries
  ui.setSnapshot(snap);
  ui.unmarkArchiveYears(['2024']);
  assert.deepEqual(ui.getRequestedArchiveYears(), ['2025']);
  assert.deepEqual(ui.collectNeededArchiveYears(), ['2025', '2024']);

  // taskNoteIndex invalidates cleanly when setSpData updates active note precedence
  ui.setSpData({
    tasks: [{ id: 't1', title: 'T1', notes: 'updated active note' }],
    archivedTasks: [{ id: 't1', title: 'T1', notes: 'archived shadow' }],
    projects: [],
    tags: [],
  });
  assert.equal(ui.resolveTaskNote('t1'), 'updated active note');
  assert.equal(ui.resolveTaskNote('t2'), 'store note 2');

  // In-flight guard prevents duplicate collection
  ui.setArchiveFetchInFlight(true);
  assert.equal(ui.isArchiveFetchInFlight(), true);
  assert.deepEqual(ui.collectNeededArchiveYears(), []);
  ui.setArchiveFetchInFlight(false);

  // -84d lookback discovers previous year from mid-February; year tab discovers anchorYear - 1
  const yoySnap = makeSnapshot({
    store: makeStore([], {
      archiveInfo: { years: ['2024', '2025'], loadedYears: [], archiveKeyCount: 2, totalCompressedBytes: 10 },
    }),
    prefs: { ...DEFAULT_PREFS, activeTab: 'today', selectedPeriod: 'year', toggles: { ...DEFAULT_TOGGLES } },
  });
  const ui2 = createUiStore();
  ui2.setSnapshot(yoySnap);
  ui2.setAnchorDay('2026-02-15');
  assert.deepEqual(ui2.collectNeededArchiveYears(), ['2025']); // -84d lands in 2025-11

  const ui3 = createUiStore();
  ui3.setSnapshot({ ...yoySnap, prefs: { ...yoySnap.prefs, activeTab: 'activity', selectedPeriod: 'year' } });
  ui3.setAnchorDay('2026-06-15');
  assert.deepEqual(ui3.collectNeededArchiveYears(), ['2025']); // year period adds anchorYear - 1

  // Malformed or empty anchorDay returns [] safely
  ui3.setAnchorDay('');
  assert.deepEqual(ui3.collectNeededArchiveYears(), []);
  ui3.setAnchorDay('bad-date');
  assert.deepEqual(ui3.collectNeededArchiveYears(), []);

  ui.markBootDefaultsApplied();
  assert.equal(ui.hasAppliedBootDefaults(), true);
  ui.setSnapshot(null);
  assert.equal(ui.getSnapshot(), null);
});

test('uiStore LRU analytics cache evicts oldest entry after 24 entries and respects invalidation', () => {
  const ui = createUiStore();
  ui.setSnapshot(makeSnapshot());
  ui.setSpData({ tasks: [], archivedTasks: [], projects: [{ id: 'p1', title: 'Alpha' }], tags: [] });

  ui.setAnchorDay('2026-12-01');
  const firstRef = ui.computeCurrentAnalytics(1000);
  assert.ok(firstRef);
  assert.equal(ui.computeCurrentAnalytics(1000), firstRef);

  // Fill 24 distinct additional days so 2026-12-01 is evicted
  for (let day = 2; day <= 25; day++) {
    ui.setAnchorDay(`2026-12-${String(day).padStart(2, '0')}`);
    ui.computeCurrentAnalytics(1000);
  }

  ui.setAnchorDay('2026-12-01');
  const afterEviction = ui.computeCurrentAnalytics(1000);
  assert.ok(afterEviction);
  assert.notEqual(afterEviction, firstRef);

  // Cache revision invalidation forces recompute even for same key
  ui.invalidateAnalyticsCache();
  const afterInvalidate = ui.computeCurrentAnalytics(1000);
  assert.notEqual(afterInvalidate, afterEviction);

  // Config change (e.g. dailyGoalMinutes) produces a distinct cache key without manual invalidation
  ui.setSnapshot(makeSnapshot({ config: { ...DEFAULT_CONFIG, dailyGoalMinutes: DEFAULT_CONFIG.dailyGoalMinutes + 60 } }));
  const afterConfigChange = ui.computeCurrentAnalytics(1000);
  assert.notEqual(afterConfigChange, afterInvalidate);
  assert.equal(afterConfigChange?.totals.periodGoalMin, DEFAULT_CONFIG.dailyGoalMinutes + 60);
});

test('toggleRegistry has no duplicate keys and exposes consistent definitions', () => {
  const chartKeys = CHART_GROUPS.flatMap((g) => g.items.map((i) => i.key));
  assert.equal(new Set(chartKeys).size, chartKeys.length);
  assert.equal(CHART_TOGGLE_DEFS.length, chartKeys.length);
  assert.deepEqual(
    CHART_TOGGLE_DEFS.map(([k]) => k),
    chartKeys,
  );

  for (const key of chartKeys) {
    assert.ok(key in DEFAULT_TOGGLES, `Unknown toggle key: ${key}`);
  }

  const insightKeys = INSIGHT_TOGGLE_DEFS.map(([k]) => k);
  assert.equal(new Set(insightKeys).size, insightKeys.length);
  assert.ok(insightKeys.includes('showInsightCallouts'));
  for (const def of KPI_FEATURE_DEFS) assert.ok(insightKeys.includes(def.key));
  for (const def of CALLOUT_TOGGLE_DEFS) assert.ok(insightKeys.includes(def.key));

  const powerKeys = [...DISPLAY_POWER_DEFS, ...BACKGROUND_POWER_DEFS].map((d) => d.key);
  assert.equal(new Set(powerKeys).size, powerKeys.length);
});

test('createSectionDiffer skips identical payloads and resets on clear', () => {
  const differ = createSectionDiffer();
  assert.equal(differ.shouldUpdate('kpis', { total: 10, items: ['a'] }), true);
  assert.equal(differ.shouldUpdate('kpis', { total: 10, items: ['a'] }), false);
  assert.equal(differ.shouldUpdate('kpis', { total: 11, items: ['a'] }), true);
  assert.equal(differ.shouldUpdate('charts', { total: 10, items: ['a'] }), true);
  differ.clear();
  assert.equal(differ.shouldUpdate('kpis', { total: 11, items: ['a'] }), true);
});

test('sendHostMessage cleans up listener on synchronous throw, resolves, and rejects host errors', async () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  let listeners: Array<(event: MessageEvent) => void> = [];
  const fakeParent = {
    postMessage: (_payload: unknown, _origin: string) => {},
  };
  const fakeWindow = {
    parent: fakeParent,
    addEventListener: (type: string, cb: (event: MessageEvent) => void) => {
      if (type === 'message') listeners.push(cb);
    },
    removeEventListener: (type: string, cb: (event: MessageEvent) => void) => {
      if (type === 'message') listeners = listeners.filter((l) => l !== cb);
    },
  };
  (globalThis as { window?: unknown }).window = fakeWindow;

  try {
    // Sync throw cleans up listener immediately
    fakeParent.postMessage = () => {
      throw new Error('post failed');
    };
    await assert.rejects(() => sendHostMessage({ type: 'getSnapshot' }), /post failed/);
    assert.equal(listeners.length, 0);

    // Normal resolve
    fakeParent.postMessage = (payload: unknown) => {
      const p = payload as { messageId: string };
      for (const cb of [...listeners]) {
        cb({ source: fakeParent, data: { messageId: p.messageId, type: 'PLUGIN_MESSAGE_RESULT', result: { ok: 1 } } } as MessageEvent);
      }
    };
    assert.deepEqual(await sendHostMessage({ type: 'getSnapshot' }), { ok: 1 });
    assert.equal(listeners.length, 0);

    // Error response
    fakeParent.postMessage = (payload: unknown) => {
      const p = payload as { messageId: string };
      for (const cb of [...listeners]) {
        cb({ source: fakeParent, data: { messageId: p.messageId, type: 'PLUGIN_MESSAGE_ERROR', error: 'boom' } } as MessageEvent);
      }
    };
    await assert.rejects(() => sendHostMessage({ type: 'getSnapshot' }), /boom/);
    assert.equal(listeners.length, 0);
  } finally {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
  }
});
