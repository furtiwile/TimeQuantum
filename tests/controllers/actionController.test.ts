import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, DEFAULT_PREFS, DEFAULT_TOGGLES, HostMessage, HostSnapshot, SESSION_KIND } from '../../src/domain/types';
import { createPowerPreset } from '../../src/domain/config';
import { createActionController } from '../../src/entrypoints/ui/controllers/actionController';
import { createUiStore } from '../../src/entrypoints/ui/state/uiStore';
import { makeStore } from '../analytics/fixtures';

function makeSnap(overrides: Partial<HostSnapshot> = {}): HostSnapshot {
  return {
    store: makeStore([
      [Math.floor(new Date(2026, 11, 21, 9, 0).getTime() / 1000), 1800, 't1', 'p1', SESSION_KIND.WORK],
    ]),
    config: DEFAULT_CONFIG,
    prefs: { ...DEFAULT_PREFS, toggles: { ...DEFAULT_TOGGLES } },
    powerPrefs: createPowerPreset('full', false),
    registeredHooks: { actionHook: true, taskEventHooks: true },
    dayContext: { todayStr: '2026-12-21', startOfNextDayDiffMs: 0 },
    ...overrides,
  };
}

test('actionController handles savePrefs, handleHostAction success/failure, and contextual error prefixes', async () => {
  const ui = createUiStore();
  ui.setSnapshot(makeSnap());
  const notes: Array<{ msg: string; type: string }> = [];
  const sent: HostMessage[] = [];
  let applied = 0;
  let shouldFail = false;

  const ctrl = createActionController({
    store: ui,
    mountedChartMap: new Map(),
    getTheme: () => ({
      isDark: false,
      bg: '#fff',
      cardBg: '#fff',
      text: '#000',
      textMuted: '#666',
      divider: '#ddd',
      primary: '#3b82f6',
      success: '#10b981',
      warning: '#f59e0b',
      danger: '#ef4444',
      fontFamily: 'system-ui',
    }),
    notify: (msg, type) => notes.push({ msg, type }),
    applyAnalyticsUpdate: () => {
      applied += 1;
    },
    fetchAllData: async () => {},
    sendMessage: async <T>(msg: HostMessage) => {
      sent.push(msg);
      if (shouldFail) throw new Error('network down');
      return { ok: true, snapshot: makeSnap() } as T;
    },
  });

  await ctrl.savePrefs();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'savePrefs');

  shouldFail = true;
  await ctrl.savePrefs();
  assert.ok(notes.at(-1)?.msg.includes('Failed to save preferences'));
  assert.equal(notes.at(-1)?.type, 'ERROR');

  // Success path returns true and applies update
  shouldFail = false;
  const ok = await ctrl.handleHostAction({ type: 'deleteHabit', habitId: 'h1' }, 'Deleted habit.');
  assert.equal(ok, true);
  assert.equal(applied, 1);
  assert.equal(notes.at(-1)?.type, 'SUCCESS');

  // Failure prefixes distinguish session vs habit actions
  shouldFail = true;
  const sessOk = await ctrl.handleHostAction({ type: 'deleteSession', key: 'k1' }, 'Deleted.');
  assert.equal(sessOk, false);
  assert.ok(notes.at(-1)?.msg.startsWith('Session action failed:'));

  const habitOk = await ctrl.handleHostAction({ type: 'restoreHabit', habitId: 'h1' }, 'Restored.');
  assert.equal(habitOk, false);
  assert.ok(notes.at(-1)?.msg.startsWith('Habit action failed:'));
});

test('actionController updates tabs, overview, filters, work mode, and merges sessions via DI', async () => {
  const ui = createUiStore();
  ui.setSnapshot(makeSnap());
  const sent: HostMessage[] = [];
  let applied = 0;

  const ctrl = createActionController({
    store: ui,
    mountedChartMap: new Map(),
    getTheme: () => ({
      isDark: false,
      bg: '#fff',
      cardBg: '#fff',
      text: '#000',
      textMuted: '#666',
      divider: '#ddd',
      primary: '#3b82f6',
      success: '#10b981',
      warning: '#f59e0b',
      danger: '#ef4444',
      fontFamily: 'system-ui',
    }),
    notify: () => {},
    applyAnalyticsUpdate: () => {
      applied += 1;
    },
    fetchAllData: async () => {},
    sendMessage: async <T>(msg: HostMessage) => {
      sent.push(msg);
      return { ok: true, snapshot: makeSnap() } as T;
    },
  });

  ctrl.handleSelectTab('week');
  assert.equal(ui.getSnapshot()?.prefs.selectedPeriod, 'week');
  assert.equal(ui.getSnapshot()?.prefs.activeTab, 'week');

  ctrl.handleSelectTab('activity');
  assert.equal(ui.getSnapshot()?.prefs.activeTab, 'activity');

  // Selecting period while on activity updates selectedPeriod without leaving activity
  ctrl.handleSelectTab('month');
  assert.equal(ui.getSnapshot()?.prefs.selectedPeriod, 'month');
  assert.equal(ui.getSnapshot()?.prefs.activeTab, 'activity');

  ctrl.handleSelectOverview();
  assert.equal(ui.getSnapshot()?.prefs.activeTab, 'month');

  ctrl.handleProjectFilterChange('p1');
  assert.equal(ui.getSnapshot()?.prefs.selectedProjectId, 'p1');

  ctrl.handleTagFilterChange('tag1');
  assert.equal(ui.getSnapshot()?.prefs.selectedTagId, 'tag1');

  ctrl.handleWorkModeChange('working');
  assert.equal(ui.getSnapshot()?.prefs.selectedWorkMode, 'working');

  ctrl.handleMergeSessions('kA', 'kB');
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(sent.some((m) => m.type === 'mergeSessions' && m.keyA === 'kA' && m.keyB === 'kB'));
  assert.ok(applied >= 7);

  // Empty snapshot guards return cleanly without throwing
  ui.setSnapshot(null);
  await ctrl.savePrefs();
  ctrl.handleSelectOverview();
  ctrl.handleSelectTab('today');
  ctrl.handleProjectFilterChange('all');
  ctrl.handleTagFilterChange('all');
  ctrl.handleWorkModeChange('all');
});
