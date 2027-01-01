import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, DEFAULT_PREFS, DEFAULT_TOGGLES, HostSnapshot } from '../../src/domain/types';
import { createPowerPreset } from '../../src/domain/config';
import { computeAnalytics } from '../../src/application/analyticsService';
import { stepAnchorDay } from '../../src/entrypoints/ui/components/toolbar';
import {
  getMonthCalendarMeta,
  getYearCalendarMeta,
  structuralSignatureFromResult,
} from '../../src/entrypoints/ui/views/charts/chartCardMeta';
import { detectMobileRuntime } from '../../src/entrypoints/host/deviceEnv';
import { makeStore } from '../analytics/fixtures';

function makeSnap(overrides: Partial<HostSnapshot> = {}): HostSnapshot {
  return {
    store: makeStore([]),
    config: DEFAULT_CONFIG,
    prefs: { ...DEFAULT_PREFS, toggles: { ...DEFAULT_TOGGLES } },
    powerPrefs: createPowerPreset('full', false),
    registeredHooks: { actionHook: true, taskEventHooks: true },
    dayContext: { todayStr: '2026-12-21', startOfNextDayDiffMs: 0 },
    ...overrides,
  };
}

test('stepAnchorDay steps today, week, month, year and guards malformed anchorDay', () => {
  assert.equal(stepAnchorDay('today', '2026-12-21', 1), '2026-12-22');
  assert.equal(stepAnchorDay('today', '2026-12-21', -1), '2026-12-20');
  assert.equal(stepAnchorDay('week', '2026-12-21', 1), '2026-12-28');
  assert.equal(stepAnchorDay('month', '2026-12-21', 1), '2027-01-01');
  assert.equal(stepAnchorDay('month', '2026-01-15', -1), '2025-12-01');
  assert.equal(stepAnchorDay('year', '2026-12-21', -1), '2025-01-01');
  assert.equal(stepAnchorDay('activity', '2026-12-21', 1, 'week'), '2026-12-28');

  // Guards malformed/empty anchorDay
  assert.equal(stepAnchorDay('month', '', 1), '');
  assert.equal(stepAnchorDay('year', 'invalid', -1), 'invalid');
});

test('structuralSignatureFromResult is stable and changes with tab, toggles, and power prefs', () => {
  const sp = { tasks: [], archivedTasks: [], projects: [], tags: [] };
  const snap = makeSnap();
  const res = computeAnalytics(snap.store, sp, snap.config, {
    tab: 'today',
    anchorDay: '2026-12-21',
    groupBy: 'project',
    selectedProjectId: 'all',
    selectedTagId: 'all',
    startOfNextDayDiffMs: 0,
    nowMs: new Date(2026, 11, 21, 12, 0).getTime(),
  });

  const sig1 = structuralSignatureFromResult(snap, '2026-12-21', res);
  const sig2 = structuralSignatureFromResult(snap, '2026-12-21', res);
  assert.equal(sig1, sig2);

  const monthSnap = makeSnap({ prefs: { ...snap.prefs, activeTab: 'month' } });
  assert.notEqual(structuralSignatureFromResult(monthSnap, '2026-12-21', res), sig1);

  const toggledSig = structuralSignatureFromResult(snap, '2026-12-21', res, {
    ...DEFAULT_TOGGLES,
    showChartGantt: false,
  });
  assert.notEqual(toggledSig, sig1);

  const lazySnap = makeSnap({ powerPrefs: { ...createPowerPreset('full', false), lazyMountCharts: true } });
  assert.notEqual(structuralSignatureFromResult(lazySnap, '2026-12-21', res), sig1);

  assert.ok(getMonthCalendarMeta(res).subtitle?.includes('tracked day'));
  assert.ok(getYearCalendarMeta(res).subtitle?.includes('tracked day'));
});

test('detectMobileRuntime handles missing window, coarse pointer, narrow width, and desktop', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  try {
    delete (globalThis as { window?: unknown }).window;
    assert.equal(detectMobileRuntime(), false);

    (globalThis as { window?: unknown }).window = {
      matchMedia: () => ({ matches: true }),
      innerWidth: 1200,
    };
    assert.equal(detectMobileRuntime(), true);

    (globalThis as { window?: unknown }).window = {
      matchMedia: () => ({ matches: false }),
      innerWidth: 640,
    };
    assert.equal(detectMobileRuntime(), false);

    (globalThis as { window?: unknown }).window = {
      matchMedia: (q: string) => ({ matches: q === '(pointer: coarse)' }),
      innerWidth: 640,
    };
    assert.equal(detectMobileRuntime(), true);

    (globalThis as { window?: unknown }).window = {
      matchMedia: () => ({ matches: false }),
      innerWidth: 1440,
    };
    assert.equal(detectMobileRuntime(), false);
  } finally {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
  }
});
