import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, DEFAULT_PREFS, DEFAULT_TOGGLES } from '../../src/domain/types';
import { hashString64, hashValue64 } from '../../src/domain/hash';
import {
  MOBILE_ESSENTIALS_TOGGLES,
  bucketIndex,
  createPowerPreset,
  hasPendingHookDetach,
  isValidSessionTuple,
  normalizeConfig,
  normalizeDevicePowerPrefs,
  normalizePrefs,
  parseDeviceBlob,
  resolveEffectiveToggles,
  sanitizeNumberMap,
  sanitizePendingRecurring,
  sanitizeStringArray,
  sanitizeStringArrayMap,
  sanitizeStringMap,
  sanitizeSummariesByDevice,
  sanitizeSummariesMap,
  createEmptyDeviceBlob,
} from '../../src/domain/config';
import { parseBackupJson } from '../../src/application/storage/exportService';
import { mergeBackupIntoBlob } from '../../src/application/storage/backupService';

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

  const p = normalizePrefs({
    activeTab: 'habits',
    groupBy: 'task',
    selectedProjectId: 'p1',
    selectedTagId: 't1',
    hoverIdleRefreshSeconds: 90.4,
    toggles: { showChartGantt: false },
  });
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

  const valid = parseDeviceBlob(
    JSON.stringify({
      deviceId: 'devX',
      updatedAt: 1,
      sessions: [[100, 60, 't1', 'p1', 0], ['bad']],
      summaries: {},
      taskTitles: { t1: 'One', bad: 42 },
      projectTitles: { p1: 'Proj' },
      deletedHabitIds: ['h9', '', 123, 'h9'],
    }),
    'fb',
  );
  assert.equal(valid.deviceId, 'devX');
  assert.equal(valid.sessions.length, 1);
  assert.deepEqual(valid.deletedHabitIds, ['h9']);
  assert.deepEqual(sanitizeStringArray('nope'), []);
  assert.deepEqual(sanitizeStringMap({ ok: 'yes', num: 1 }), { ok: 'yes' });
  assert.equal(isValidSessionTuple([100, -1, 't', 'p', 0]), false);
  assert.equal(bucketIndex(99999, [100, 200]), 2);

  assert.deepEqual(sanitizeStringArrayMap(null), {});
  assert.deepEqual(sanitizeStringArrayMap({ a: ['x', '', 1], b: [], c: 'bad' }), { a: ['x'] });
  assert.deepEqual(sanitizeNumberMap(null), {});
  assert.deepEqual(sanitizeNumberMap({ ok: 10, zero: 0, neg: -1, nan: NaN, str: '5' }), { ok: 10, zero: 0 });
  assert.deepEqual(sanitizePendingRecurring(null), {});
  assert.deepEqual(
    sanitizePendingRecurring({
      ok: { taskId: 't1', repeatCfgId: 'r1', dueDay: '2026-12-27', title: 'Daily' },
      noTitle: { taskId: 't2', repeatCfgId: 'r2', dueDay: '2026-12-27' },
      skipNull: null,
      skipBad: { taskId: 123 },
    }),
    {
      ok: { taskId: 't1', repeatCfgId: 'r1', dueDay: '2026-12-27', title: 'Daily' },
      noTitle: { taskId: 't2', repeatCfgId: 'r2', dueDay: '2026-12-27', title: '' },
    },
  );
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

test('normalizePrefs and normalizeDevicePowerPrefs validate work classification and work_status grouping', () => {
  const prefs = normalizePrefs({
    groupBy: 'work_status',
    defaultGroupBy: 'work_status',
    workingTagIds: ['w1', 'w1', '', 42],
    nonWorkingTagIds: ['nw1'],
    workingProjectIds: ['pw1', 'pw1', '', 7],
    nonWorkingProjectIds: ['pnw1'],
    defaultWorkClassification: 'non_working',
    workTagConflictRule: 'non_working_wins',
    defaultWorkMode: 'working',
    selectedWorkMode: 'non_working',
    nonWorkGanttStyle: 'hollow',
    toggles: { showWorkModeBadge: false },
  });
  assert.equal(prefs.groupBy, 'work_status');
  assert.equal(prefs.defaultGroupBy, 'work_status');
  assert.deepEqual(prefs.workingTagIds, ['w1']);
  assert.deepEqual(prefs.nonWorkingTagIds, ['nw1']);
  assert.deepEqual(prefs.workingProjectIds, ['pw1']);
  assert.deepEqual(prefs.nonWorkingProjectIds, ['pnw1']);
  assert.equal(prefs.defaultWorkClassification, 'non_working');
  assert.equal(prefs.workTagConflictRule, 'non_working_wins');
  assert.equal(prefs.defaultWorkMode, 'working');
  assert.equal(prefs.selectedWorkMode, 'non_working');
  assert.equal(prefs.nonWorkGanttStyle, 'hollow');
  assert.equal(prefs.toggles.showWorkModeBadge, false);

  const fallback = normalizePrefs({
    defaultWorkClassification: 'invalid',
    workTagConflictRule: 'invalid',
    defaultWorkMode: 'invalid',
    selectedWorkMode: 'invalid',
    nonWorkGanttStyle: 'invalid',
  });
  assert.equal(fallback.defaultWorkClassification, 'working');
  assert.equal(fallback.workTagConflictRule, 'working_wins');
  assert.equal(fallback.defaultWorkMode, 'all');
  assert.equal(fallback.selectedWorkMode, 'all');
  assert.equal(fallback.nonWorkGanttStyle, 'stripes');
  assert.equal(fallback.toggles.showWorkModeBadge, true);

  const power = normalizeDevicePowerPrefs({ deviceDefaultGroupBy: 'work_status' }, false);
  assert.equal(power.deviceDefaultGroupBy, 'work_status');
});

test('hashString64 and hashValue64 distinguish values deterministically without collisions', () => {
  assert.equal(hashString64('hello'), hashString64('hello'));
  assert.notEqual(hashString64('hello'), hashString64('world'));
  assert.notEqual(hashString64('a'), hashString64('aa'));

  assert.equal(hashValue64({ a: 1, b: [true, 2.5, 'x'] }), hashValue64({ a: 1, b: [true, 2.5, 'x'] }));
  assert.notEqual(hashValue64({ a: 1 }), hashValue64({ a: 2 }));
  assert.notEqual(hashValue64(1), hashValue64('1'));
  assert.notEqual(hashValue64(null), hashValue64(undefined));
  assert.notEqual(hashValue64([1, 2]), hashValue64([2, 1]));
});

test('array-shaped maps are rejected safely, summary sanitizers filter invalid entries, and mergeBackupIntoBlob counts addedSessions accurately with tombstones', () => {
  assert.deepEqual(sanitizeStringMap(['a', 'b']), {});
  assert.deepEqual(sanitizeStringArrayMap([['a']]), {});
  assert.deepEqual(sanitizeNumberMap([1, 2]), {});
  assert.deepEqual(sanitizePendingRecurring([]), {});
  assert.deepEqual(sanitizeSummariesMap(['bad']), {});
  assert.deepEqual(sanitizeSummariesByDevice(['bad']), {});

  const blobFromArrays = parseDeviceBlob(
    JSON.stringify({
      deviceId: 'dArr',
      sessions: [],
      taskTitles: ['oops'],
      taskTags: ['oops'],
      dailyGoals: [120],
      pendingRecurring: ['oops'],
      habits: ['oops'],
      summaries: ['oops'],
    }),
    'fb',
  );
  assert.deepEqual(blobFromArrays.taskTitles, {});
  assert.deepEqual(blobFromArrays.taskTags, {});
  assert.deepEqual(blobFromArrays.dailyGoals, {});
  assert.deepEqual(blobFromArrays.pendingRecurring, {});
  assert.deepEqual(blobFromArrays.habits, {});
  assert.deepEqual(blobFromArrays.summaries, {});

  const backupFromArrays = parseBackupJson(
    JSON.stringify({
      schema: 1,
      sessions: [],
      summaries: ['oops'],
      summariesByDevice: { d1: ['bad'] },
    }),
  );
  assert.deepEqual(backupFromArrays.summaries, {});
  assert.deepEqual(backupFromArrays.summariesByDevice, {});

  const sums = sanitizeSummariesMap({
    '2026-01': { month: '2026-01', workSec: 3600, breakSec: -5, byProject: { p1: 3600, bad: NaN }, hourTotalsSec: new Array(24).fill(1) },
    bad: null,
  });
  assert.equal(sums['2026-01'].workSec, 3600);
  assert.equal(sums['2026-01'].breakSec, 0);
  assert.deepEqual(sums['2026-01'].byProject, { p1: 3600 });
  assert.equal(sums.bad, undefined);

  const byDev = sanitizeSummariesByDevice({ d1: sums, d2: [] });
  assert.equal(byDev.d1['2026-01'].workSec, 3600);
  assert.equal(byDev.d2, undefined);

  // Tombstoned existing session must NOT mask a newly imported session in addedSessions
  const target = createEmptyDeviceBlob('dev1');
  target.sessions = [
    [1000, 600, 'tTomb', 'p1', 0],
    [2000, 600, 'tKeep', 'p1', 0],
  ];
  target.deletedSessionKeys = ['1000:600:tTomb:0'];
  const res = mergeBackupIntoBlob(target, {
    schema: 1,
    exportedAt: '2026-12-27T00:00:00.000Z',
    pluginVersion: '0.2.1',
    sessions: [[3000, 900, 'tNew', 'p1', 0]],
    summaries: {},
    taskTitles: {},
    projectTitles: {},
  });
  assert.equal(res.addedSessions, 1);
  assert.equal(target.sessions.length, 2);
});
